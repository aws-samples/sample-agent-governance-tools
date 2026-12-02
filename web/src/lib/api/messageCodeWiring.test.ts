import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import IntlMessageFormat from "intl-messageformat";

import { messageFromError } from "./messageCode.ts";

// 메시지 코드 렌더러가 «프로덕션에 배선돼 있는가».
//
// ⚠️ 이 파일이 생긴 이유 — 2026-09-09 적대적 리뷰가 P1 머지 차단으로 잡았어요:
// `messageFromError` 를 만들고, 카탈로그·export·ICU 인자까지 게이트로 지키면서, **프로덕션
// 호출부가 0** 이었어요. 백엔드가 `deploy.runtime_name_taken` 을 보내도 화면은
// `error.message`(한국어 폴백)를 그대로 그려서, 영어 로케일의 검증 실패·충돌 문구가 전부
// 한국어로 나왔어요.
//
// 세 게이트가 전부 초록이었는데도 기능의 절반이 죽어 있었어요. 그것들은 「카탈로그가
// 정합한가」를 재고, 이 파일은 「그 카탈로그가 화면에 닿는가」를 재요. AGENTS.md 의
// 「A check that is not wired in production is not a check」가 검사가 아니라 «기능» 에도
// 적용된 사례예요.
//
// 그래서 두 가지를 단정해요.
//   ① 실제 `ApiError` 모양을 넣으면 영어 카탈로그 문장이 나오고 한국어가 새지 않는다 (동작)
//   ② 오류를 그리는 프로덕션 경로가 렌더러를 «실제로 부른다» (배선)
//
// ②가 없으면 ①은 「함수가 동작한다」만 말해요 — 그게 정확히 이 결함의 모양이었어요.

const WEB_ROOT = new URL("../../../", import.meta.url);

function source(relative: string): string {
  return readFileSync(new URL(relative, WEB_ROOT), "utf8");
}

/** 코드 → 문장. 실제 en 카탈로그를 읽어요. */
function englishCatalog(): Map<string, string> {
  const tree = JSON.parse(source("messages/en/messageCodes.json")) as Record<string, unknown>;
  const out = new Map<string, string>();
  const walk = (node: Record<string, unknown>, prefix: string) => {
    for (const [key, value] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (value !== null && typeof value === "object") walk(value as Record<string, unknown>, path);
      else if (typeof value === "string") out.set(path, value);
    }
  };
  walk(tree, "");
  return out;
}

/** `useTranslations("messageCodes")` 가 화면에 주는 것과 같은 모양의 번역기. */
function translator(locale: "ko" | "en") {
  const tree = JSON.parse(
    source(`messages/${locale}/messageCodes.json`),
  ) as Record<string, unknown>;
  const read = (key: string): string | undefined => {
    let node: unknown = tree;
    for (const part of key.split(".")) {
      node =
        node !== null && typeof node === "object"
          ? (node as Record<string, unknown>)[part]
          : undefined;
    }
    return typeof node === "string" ? node : undefined;
  };
  const t = (key: string, values?: Record<string, unknown>) => {
    const template = read(key);
    if (template === undefined) throw new Error(`missing key: ${key}`);
    return String(new IntlMessageFormat(template, locale).format(values ?? {}));
  };
  return Object.assign(t, { has: (key: string) => read(key) !== undefined });
}

/** 서버가 실제로 보내는 detail 봉투. `error_detail()` 이 만드는 모양이에요. */
function apiError(code: string, params: Record<string, unknown>, koreanFallback: string) {
  const detail = { code, params, message: koreanFallback };
  return Object.assign(new Error(koreanFallback), {
    name: "ApiError",
    status: 409,
    detail,
    responseDetail: detail,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// ① 동작 — 영어 로케일에서 한국어가 새지 않는가
// ─────────────────────────────────────────────────────────────────────────────

test("an ApiError carrying a code renders the English sentence, not the Korean fallback", () => {
  const err = apiError(
    "deploy.runtime_name_taken",
    { name: "order-bot" },
    "「order-bot」 이름의 에이전트가 이미 배포돼 있어요. 다른 이름으로 바꿔 주세요.",
  );

  const rendered = messageFromError(err, translator("en"), "fallback");

  // 값이 실제로 꽂혀야 해요 — 인자가 사라지면 어떤 이름이 문제인지 말하지 못해요.
  assert.match(rendered, /order-bot/);
  // 이게 이 파일의 핵심 단정이에요. 배선이 없으면 여기 한국어가 남아요.
  assert.doesNotMatch(rendered, /[가-힣]/, `영어 화면에 한국어가 새요: ${rendered}`);
  assert.equal(rendered, englishCatalog().get("deploy.runtime_name_taken")!.replace("{name}", "order-bot"));
});

test("the same ApiError renders Korean in the ko locale", () => {
  // 양성 대조 — 한국어 화면이 영어로 바뀌지 않아야 해요(로케일을 무시하는 배선도 결함이에요).
  const err = apiError("deploy.runtime_name_taken", { name: "order-bot" }, "폴백");
  const rendered = messageFromError(err, translator("ko"), "fallback");
  assert.match(rendered, /order-bot/);
  assert.match(rendered, /[가-힣]/);
});

test("an ApiError with no code still shows the server sentence", () => {
  // 라우터 204곳 중 일부만 전환했으므로 «코드 없는» 응답이 정상적으로 존재해요. 그때 빈 문장이나
  // 코드 이름이 아니라 서버 문장이 나와야 해요(ADR-0122 결정 4).
  const detail = { message: "코드 없는 서버 문장이에요." };
  const err = Object.assign(new Error(detail.message), {
    status: 422,
    detail,
    responseDetail: detail,
  });
  assert.equal(messageFromError(err, translator("en"), "fallback"), "코드 없는 서버 문장이에요.");
});

test("a code the web does not know falls back instead of printing the key name", () => {
  // 백엔드를 먼저 배포하면 실제로 일어나요. 화면에 `deploy.some_new_code` 가 찍히면 안 돼요.
  const err = apiError("deploy.some_code_added_after_the_web_shipped", {}, "서버 문장.");
  const rendered = messageFromError(err, translator("en"), "fallback");
  assert.doesNotMatch(rendered, /deploy\.some_code/);
  assert.equal(rendered, "서버 문장.");
});

// ─────────────────────────────────────────────────────────────────────────────
// ② 배선 — 프로덕션이 렌더러를 실제로 부르는가
//
// 이쪽이 P1 의 본체예요. ①만 있으면 「함수가 동작한다」를 확인할 뿐이고, 그 함수를 아무도
// 부르지 않는 상태가 정확히 이 결함이었어요.
// ─────────────────────────────────────────────────────────────────────────────

test("the renderer has production call sites, not only tests", () => {
  const hits: string[] = [];
  const walk = (dir: URL) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) {
        walk(child);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name) || entry.name.includes(".test.")) continue;
      const text = readFileSync(child, "utf8");
      if (/\b(messageFromError|useApiErrorMessage|apiError\()/.test(text)) {
        hits.push(child.pathname.slice(WEB_ROOT.pathname.length));
      }
    }
  };
  walk(new URL("src/", WEB_ROOT));

  // 정의 파일 자신은 호출부가 아니에요.
  const callSites = hits.filter(
    (p) => !p.endsWith("lib/api/messageCode.ts") && !p.endsWith("lib/api/useApiErrorMessage.ts"),
  );

  assert.ok(
    callSites.length >= 10,
    "렌더러를 부르는 프로덕션 파일이 " +
      `${callSites.length}개예요 — 배선이 사라졌어요. 오류 문구가 서버 폴백(한국어)으로 ` +
      "돌아갔다는 뜻이에요:\n  " +
      callSites.join("\n  "),
  );
});

test("the toast provider renders error bodies through the catalog", () => {
  // 오류 토스트는 «단일 통로» 예요. 여기가 끊기면 화면 여러 곳이 한 번에 한국어로 돌아가요.
  const toast = source("src/components/ui/toast.tsx");
  assert.match(toast, /apiError:/, "ToastApi 에 apiError 통로가 없어요");
  assert.match(toast, /messageFromError\(/, "토스트가 렌더러를 부르지 않아요");
  assert.match(toast, /useTranslations\("messageCodes"\)/, "토스트가 코드 카탈로그를 안 읽어요");
});

test("no client component still renders a raw server error string", () => {
  // 서버 폴백(한국어)을 그대로 그리는 «두» 패턴을 봐요.
  //
  //   ① `e instanceof Error ? e.message : t("…")`
  //   ② `errorMessage(e, t("…"))` — `components/admin/access/shared.tsx` 의 공용 헬퍼로,
  //      `error.message` 를 그대로 돌려줘요. 33곳에서 쓰였어요.
  //
  // ⚠️ 첫 판은 ①만 봤고 **불완전했어요.** ②를 쓰는 커넥터 화면이 영어 로케일에서
  // 「endpoint 는 `https://` 로 시작하는 주소여야 해요.」를 그렸는데 게이트는 초록이었어요 —
  // 브라우저로 실제 오류를 일으켜서야 잡혔어요(2026-09-09). 정규식 게이트는 «자기가 아는
  // 패턴만» 봐요. 새 렌더 경로가 생기면 여기도 늘려야 해요.
  const offenders: string[] = [];
  const walk = (dir: URL) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) {
        walk(child);
        continue;
      }
      if (!entry.name.endsWith(".tsx") || entry.name.includes(".test.")) continue;
      const text = readFileSync(child, "utf8");
      if (!text.includes('"use client"')) continue;
      // ① `X instanceof Error ? X.message : t(...)`
      // ② `errorMessage(X, …)` — 공용 헬퍼가 `error.message` 를 그대로 돌려줘요.
      //    정의 자신(`function errorMessage(`)은 제외해요.
      const raw = /\b(\w+) instanceof Error \? \1\.message : t\(/.test(text);
      const helper = /(?<!function )\berrorMessage\(/.test(text);
      if (raw || helper) {
        offenders.push(child.pathname.slice(WEB_ROOT.pathname.length));
      }
    }
  };
  walk(new URL("src/", WEB_ROOT));

  assert.deepEqual(
    offenders,
    [],
    "서버 오류 문장을 그대로 그리는 클라이언트 컴포넌트예요 — " +
      "`apiMessage(err, t(\"…\"))` 로 바꿔야 영어 화면에 한국어가 안 새요:\n  " +
      offenders.join("\n  "),
  );
});

test("negative control: the raw-string scan actually matches the old pattern", () => {
  // 계측기 — 정규식이 옛 패턴을 실제로 잡는지. 안 잡으면 위 검사가 공허해요.
  const rx = /\b(\w+) instanceof Error \? \1\.message : t\(/;
  assert.match('const m = e instanceof Error ? e.message : t("x");', rx);
  assert.match('err instanceof Error ? err.message : t("a.b")', rx);
  // 배선된 형태는 잡히지 «않아야» 해요.
  assert.doesNotMatch('apiMessage(e, t("x"))', rx);

  // ② 공용 헬퍼 패턴 — 이걸 안 보면 33곳이 조용히 한국어로 남아요(2026-09-09 실제 사례).
  const helperRx = /(?<!function )\berrorMessage\(/;
  assert.match('setError(errorMessage(caught, t("register.createFailed")));', helperRx);
  assert.doesNotMatch('function errorMessage(error: unknown, fallback: string): string {', helperRx);
  assert.doesNotMatch('setError(apiMessage(caught, t("register.createFailed")));', helperRx);
  // 변수 이름이 다르면 같은 패턴이 아니에요(백참조 확인).
  assert.doesNotMatch('a instanceof Error ? b.message : t("x")', rx);
});
