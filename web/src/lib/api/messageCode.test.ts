import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import IntlMessageFormat from "intl-messageformat";

import { icuArguments, flatten } from "../../i18n/catalogParity.ts";
import { messageFromError, readMessageCode, remediationFromError } from "./messageCode.ts";

// 백엔드 메시지 코드 계약의 게이트.
//
// **기대값의 소유자가 검사 대상과 다르다는 점이 이 파일의 요점이에요.** 코드 목록과 인자
// 이름은 `api/src/agora/shared/message_codes.py` 가 정하고 `api/message-codes.json` 으로
// 내보내요. 여기서 검사하는 건 웹 카탈로그예요. 웹 카탈로그에서 기대값을 뽑아 웹 카탈로그를
// 검사하면 아무것도 검사하지 않는 것이 돼요(AGENTS.md 「Gates must not validate themselves」).
//
// api 쪽에는 짝이 되는 검사가 따로 있어요 — `api/tests/test_message_codes.py` 가 내보낸 JSON
// 이 소스와 같은지 단정해요. 그게 없으면 이 게이트는 «낡은» 목록을 검사하게 돼요.

const API_CATALOG = JSON.parse(
  readFileSync(new URL("../../../../api/message-codes.json", import.meta.url), "utf8"),
) as {
  version: number;
  codes: Record<string, { ko: string; params: string[]; note?: string }>;
};

function webCatalog(locale: "ko" | "en"): Map<string, unknown> {
  const raw = readFileSync(
    new URL(`../../../messages/${locale}/messageCodes.json`, import.meta.url),
    "utf8",
  );
  return flatten(JSON.parse(raw) as Record<string, unknown>);
}

// ─────────────────────────────────────────────────────────────────────────────
// 계측기 — 읽고 있는 게 정말 있는지부터
// ─────────────────────────────────────────────────────────────────────────────

test("the api export is readable and non-empty", () => {
  // 파일을 못 읽으면 아래 검사가 전부 «0건 비교» 로 공허하게 통과해요.
  assert.equal(API_CATALOG.version, 1);
  const codes = Object.keys(API_CATALOG.codes);
  assert.ok(codes.length >= 40, `코드가 ${codes.length}개뿐이에요 — 내보내기가 낡았어요`);
  assert.ok(API_CATALOG.codes["deploy.runtime_name_taken"], "알려진 코드가 없어요");
});

// ─────────────────────────────────────────────────────────────────────────────
// 실물 대조
// ─────────────────────────────────────────────────────────────────────────────

test("every backend message code has a sentence in both locales", () => {
  const ko = webCatalog("ko");
  const en = webCatalog("en");
  const missing: string[] = [];

  for (const code of Object.keys(API_CATALOG.codes)) {
    // 코드는 `a.b` 이고 카탈로그는 중첩이라, 평면화하면 키가 코드와 정확히 같아요.
    if (typeof ko.get(code) !== "string") missing.push(`ko/${code}`);
    if (typeof en.get(code) !== "string") missing.push(`en/${code}`);
  }

  assert.deepEqual(
    missing,
    [],
    `백엔드가 보내는 코드에 문장이 없어요 — 그 화면에는 코드 이름이 그대로 보여요:\n  ${missing.join("\n  ")}`,
  );
});

test("the web catalog has no code the backend never sends", () => {
  // 죽은 문장은 유지 비용이고, 코드 이름을 바꿨는데 옛 항목을 안 지운 신호이기도 해요.
  const known = new Set(Object.keys(API_CATALOG.codes));
  const stale = [...webCatalog("ko").keys()].filter((code) => !known.has(code));
  assert.deepEqual(stale, [], `백엔드에 없는 코드예요:\n  ${stale.join("\n  ")}`);
});

test("the ko sentence matches the backend fallback verbatim", () => {
  // 두 곳에 같은 문장이 있는 건 중복이지만, 갈라지면 «같은 오류가 두 문장» 이 돼요 —
  // 코드를 아는 화면과 모르는 소비자가 서로 다른 말을 듣게 돼요.
  const ko = webCatalog("ko");
  const drifted: string[] = [];

  for (const [code, meta] of Object.entries(API_CATALOG.codes)) {
    const value = ko.get(code);
    if (typeof value === "string" && value !== meta.ko) {
      drifted.push(`${code}\n      api: ${meta.ko}\n      web: ${value}`);
    }
  }

  assert.deepEqual(
    drifted,
    [],
    `ko 문장이 백엔드 폴백과 달라요 — \`uv run python -m agora.shared.message_codes\` 후 ko 를 다시 생성해요:\n  ${drifted.join("\n  ")}`,
  );
});

/**
 * 문장을 «실제 ICU 엔진으로» 렌더해서, 넘긴 값이 결과에 나타나는지 봐요.
 *
 * 정규식으로 인자를 세는 대신 이렇게 하는 이유 — 정규식은 ICU 문법의 재구현이고, 재구현이
 * 틀리면 게이트가 정상 문장을 결함으로 보고해요. 실제로 그렇게 됐어요(2026-09-09): 첫 판이
 * 작은따옴표를 무조건 이스케이프로 읽어 `Couldn't find version {version}.` 같은 정상 영어
 * 7건을 결함으로 신고했어요. ICU 기본 모드에서 `'` 는 `{`·`}`·`#` 앞에서만 이스케이프예요.
 *
 * 화면을 그릴 때 쓰는 엔진(`intl-messageformat`, next-intl 의 의존성)으로 직접 재면 그
 * 재구현이 필요 없어요. 판정 기준도 더 정확해요 — 「인자로 파싱되나」가 아니라
 * 「값이 실제로 화면에 나타나나」예요.
 */
function rendersArgument(
  message: string,
  locale: string,
  name: string,
  allArgs: readonly string[] = [name],
): boolean {
  // 판정 방법: **대상 인자의 값만 바꿔 두 번 렌더하고 결과가 달라지는지** 봐요.
  //
  // 「센티넬 문자열이 결과에 들어 있나」로 재지 않는 이유 — ICU plural 안의 `#` 은 «숫자» 를
  // 요구하고 로케일 천단위 구분까지 붙여요(`1,234`). 문자열 센티넬을 넘기면 정상 plural 문장이
  // 결함으로 보여요. 2026-09-09 에 실제로 그렇게 됐어요(이 파일에서 세 번째 계측기 결함이에요).
  //
  // 「값을 바꾸면 출력이 바뀐다」는 문자열·숫자·plural·select 를 한 규칙으로 덮고, 「값이 화면에
  // 나타나는가」라는 우리가 재려던 사실과 정확히 같아요.
  //
  // ⚠️ 선언된 인자를 «전부» 채워요. 대상 하나만 넘기면 나머지가 빈 값이라 포매터가 던지고,
  // 그 예외를 「값이 안 나타난다」로 읽게 돼요(두 번째 계측기 결함이었어요).
  function render(target: string | number): string | null {
    const values: Record<string, string | number> = {};
    for (const arg of allArgs) {
      values[arg] = arg === name ? target : `__${arg.toUpperCase()}__`;
    }
    try {
      const out = new IntlMessageFormat(message, locale).format(values);
      return typeof out === "string" ? out : String(out);
    } catch {
      return null;
    }
  }

  // 문자열 두 값 → 다르면 렌더돼요.
  const a = render("__AAA__");
  const b = render("__BBB__");
  if (a !== null && b !== null && a !== b) return true;

  // 숫자 두 값 → plural·number 인자를 덮어요. 1 과 7 은 plural 분기가 갈리는 값이에요.
  const one = render(1);
  const many = render(7);
  if (one !== null && many !== null && one !== many) return true;

  // 어느 쪽으로도 출력이 안 바뀌면 그 인자는 문장에 닿지 않아요(파싱 실패 포함).
  return false;
}


test("declared params actually render in both locales", () => {
  // 이게 이 파일에서 가장 값이 큰 검사예요. 값이 안 꽂히면 오류 메시지가 어떤 대상 때문인지
  // 말하지 못해요 — 「이름이 이미 있어요」인데 «어떤» 이름인지 안 나와요.
  //
  // 실제로 두 종류가 발생했어요(2026-09-09): ⑴ params 를 선언하고 문장에 안 넣은 코드 15건,
  // ⑵ `'{name}'` 처럼 작은따옴표로 감싸 ICU 가 리터럴로 읽은 코드 4건. ⑵ 는 눈으로 보면
  // 인자가 있어 보여서 특히 놓치기 쉬워요.
  const problems: string[] = [];

  for (const locale of ["ko", "en"] as const) {
    const catalog = webCatalog(locale);
    for (const [code, meta] of Object.entries(API_CATALOG.codes)) {
      const value = catalog.get(code);
      if (typeof value !== "string") continue; // 위 테스트가 이미 보고해요.

      for (const name of meta.params) {
        if (!rendersArgument(value, locale, name, meta.params)) {
          problems.push(
            `${locale}/${code}: {${name}} 값이 렌더 결과에 안 나타나요 (문장: ${value})`,
          );
        }
      }

      // 반대 방향 — 백엔드가 안 보내는 인자를 문장이 요구하면 그 자리가 비어요.
      const declared = new Set(meta.params);
      for (const name of icuArguments(value)) {
        if (!declared.has(name)) {
          problems.push(
            `${locale}/${code}: {${name}} 을 쓰는데 백엔드가 그 인자를 안 보내요` +
              ` (선언: [${meta.params.join(", ")}])`,
          );
        }
      }
    }
  }

  assert.deepEqual(problems, [], `ICU 인자가 어긋나요:\n  ${problems.join("\n  ")}`);
});

test("negative control: the render check catches a quote-escaped placeholder", () => {
  // 이 게이트의 이빨. `'{name}'` 은 ICU 리터럴이라 값이 «안» 꽂혀요 — 실제 엔진으로 확인해요.
  assert.equal(rendersArgument("'{name}' 이름이 이미 있어요", "ko", "name"), false);
  // 「」 로 감싸면 값이 살아 있어야 해요 — 그래서 이 형태를 골랐어요.
  assert.equal(rendersArgument("「{name}」 이름이 이미 있어요", "ko", "name"), true);
  // 선언만 하고 문장에 안 넣은 경우.
  assert.equal(rendersArgument("이름이 이미 있어요", "ko", "name"), false);
  // ⚠️ 영어 아포스트로피는 이스케이프가 «아니에요» — 이게 없으면 정상 영어가 전부 빨개져요.
  assert.equal(rendersArgument("Couldn't find version {version}.", "en", "version"), true);
  assert.equal(rendersArgument("That tool isn't in the ledger: {tool}", "en", "tool"), true);
  // 파싱이 깨지는 문장도 결함으로 봐요.
  assert.equal(rendersArgument("unbalanced {name", "en", "name"), false);

  // ⚠️ 인자가 «둘 이상» 인 문장 — 나머지를 안 채우면 포매터가 던져서 정상 문장이 결함으로
  // 보여요. 계측기가 실제로 그 함정을 넘는지 확인해요.
  const two = "같은 이름의 {name} {version}이(가) 이미 있어요";
  assert.equal(rendersArgument(two, "ko", "name", ["name", "version"]), true);
  assert.equal(rendersArgument(two, "ko", "version", ["name", "version"]), true);
  // 전체를 안 넘기면 «못 잡는다» 는 것도 값으로 남겨요 — 이게 그 결함의 모양이에요.
  assert.equal(rendersArgument(two, "ko", "name"), false);
});

test("negative control: icuArguments agrees with the real engine on the quote rule", () => {
  // 위 검사의 «반대 방향» 은 여전히 정규식을 쓰니, 그 정규식이 엔진과 어긋나지 않는지 봐요.
  assert.equal(icuArguments("'{name}' 이름이 이미 있어요").size, 0);
  assert.deepEqual([...icuArguments("「{name}」 이름이 이미 있어요")], ["name"]);
  assert.deepEqual([...icuArguments("Couldn't find version {version}.")], ["version"]);
  assert.deepEqual([...icuArguments("It doesn't have {tool} or {other}.")].sort(), [
    "other",
    "tool",
  ]);
});

// ─────────────────────────────────────────────────────────────────────────────
// 렌더러
// ─────────────────────────────────────────────────────────────────────────────

function translator(messages: Record<string, string>) {
  const t = (key: string, values?: Record<string, unknown>) => {
    const template = messages[key];
    if (template === undefined) throw new Error(`missing key: ${key}`);
    return template.replace(/\{(\w+)\}/g, (_, name: string) =>
      values && name in values ? String(values[name]) : `{${name}}`,
    );
  };
  return Object.assign(t, { has: (key: string) => key in messages });
}

test("readMessageCode pulls the code and params, and refuses anything else", () => {
  assert.deepEqual(
    readMessageCode({ detail: { code: "deploy.name_invalid", params: { name: "a b" } } }),
    { code: "deploy.name_invalid", params: { name: "a b" } },
  );
  // params 가 없으면 빈 객체 — undefined 를 흘리면 호출부가 매번 방어해야 해요.
  assert.deepEqual(readMessageCode({ detail: { code: "common.forbidden" } }), {
    code: "common.forbidden",
    params: {},
  });
  assert.equal(readMessageCode({ detail: "문자열 detail" }), undefined);
  assert.equal(readMessageCode({ detail: { code: "   " } }), undefined);
  assert.equal(readMessageCode(undefined), undefined);
  assert.equal(readMessageCode(new Error("plain")), undefined);
  // params 가 배열이면 ICU 인자로 쓸 수 없어요 — 빈 객체로 떨어뜨려요.
  assert.deepEqual(readMessageCode({ detail: { code: "x.y", params: [1, 2] } }), {
    code: "x.y",
    params: {},
  });
});

test("messageFromError prefers the catalog over the server sentence", () => {
  const t = translator({ "deploy.runtime_name_taken": "An agent named {name} is already deployed." });
  const error = Object.assign(new Error("ignored"), {
    status: 409,
    detail: {
      code: "deploy.runtime_name_taken",
      params: { name: "order-bot" },
      message: "「order-bot」 이름의 에이전트가 이미 배포돼 있어요.",
    },
    responseDetail: {
      code: "deploy.runtime_name_taken",
      message: "「order-bot」 이름의 에이전트가 이미 배포돼 있어요.",
    },
  });

  const rendered = messageFromError(error, t, "fallback");
  assert.equal(rendered, "An agent named order-bot is already deployed.");
  // 서버 한국어가 영어 화면에 새어 나오지 않아야 해요 — 이게 이 함수의 존재 이유예요.
  assert.doesNotMatch(rendered, /[가-힣]/);
});

test("messageFromError falls back to the server sentence when the code is unknown to the web", () => {
  // 백엔드를 먼저 배포하면 실제로 일어나요. 코드 이름을 화면에 찍는 것보다 서버 문장이 나아요.
  const t = translator({});
  const error = Object.assign(new Error("ignored"), {
    status: 409,
    detail: { code: "deploy.some_new_code", message: "새 코드예요." },
    responseDetail: { code: "deploy.some_new_code", message: "새 코드예요." },
  });
  assert.equal(messageFromError(error, t, "fallback"), "새 코드예요.");
});

test("messageFromError uses the caller fallback when there is nothing else", () => {
  const t = translator({});
  assert.equal(messageFromError(undefined, t, "Couldn't load this."), "Couldn't load this.");
  assert.equal(messageFromError({}, t, "Couldn't load this."), "Couldn't load this.");
});

test("messageFromError survives a broken message instead of taking the screen down", () => {
  // 오류를 보여주는 경로가 자기 때문에 죽으면 사용자는 원래 오류 대신 빈 화면을 봐요.
  const t = Object.assign(
    (): string => {
      throw new Error("ICU parse failure");
    },
    { has: () => true },
  );
  const error = Object.assign(new Error("plain message"), {
    status: 500,
    detail: { code: "common.unexpected" },
    responseDetail: { code: "common.unexpected" },
  });
  assert.equal(messageFromError(error, t, "fallback"), "plain message");
});

test("remediationFromError returns the prescription only when it is a real string", () => {
  assert.equal(
    remediationFromError({ detail: { remediation: "다시 시도해 주세요." } }),
    "다시 시도해 주세요.",
  );
  assert.equal(remediationFromError({ detail: { remediation: "  " } }), undefined);
  assert.equal(remediationFromError({ detail: {} }), undefined);
  assert.equal(remediationFromError(null), undefined);
});
