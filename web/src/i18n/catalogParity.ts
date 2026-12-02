// 두 로케일 카탈로그가 어긋난 지점을 «값으로» 계산해요.
//
// 왜 순수 모듈로 뺐나 — 이 규칙은 테스트가 단정하는 대상이면서, 그 테스트가 실제로 이가
// 있는지 증명하는 음성 대조에도 필요해요. 검사 로직이 테스트 파일 안에만 있으면 음성 대조를
// 쓸 수 없어요(AGENTS.md 「A new gate needs a negative control in the same commit」).
//
// 여기서 «찾아내야 하는» 결함은 네 가지예요.
//   ① 한쪽에만 있는 키 — 그 로케일에서 화면에 키 이름(`catalog.title`)이 그대로 보여요.
//   ② en 값에 남은 한글 — 미번역. 빌드는 통과하고 화면만 반쪽이 한국어예요.
//   ③ ICU placeholder 불일치 — `{count}` 를 한쪽에서 빠뜨리면 그 로케일에서 숫자가 사라져요.
//   ④ 빈 문자열 — 라벨 자리가 조용히 사라져요. 「없음」과 구분이 안 돼요.

export type CatalogTree = Record<string, unknown>;

export type ParityFinding = {
  kind: "missing" | "extra" | "untranslated" | "placeholder" | "empty" | "type";
  key: string;
  detail: string;
};

/** 중첩 객체를 `a.b.c` 형태의 평면 맵으로 펴요. */
export function flatten(tree: CatalogTree, prefix = ""): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      for (const [nested, nestedValue] of flatten(value as CatalogTree, path)) {
        out.set(nested, nestedValue);
      }
    } else {
      out.set(path, value);
    }
  }
  return out;
}

const HANGUL = /[가-힣]/;

/**
 * ICU 메시지에서 최상위 인자 이름을 뽑아요.
 *
 * `{count, plural, =1 {1 item} other {# items}}` 에서 `count` 하나만 나와야 해요 —
 * plural 분기 안의 `{1 item}` 같은 리터럴은 인자가 아니에요. 그래서 정규식이 아니라
 * 중괄호 깊이를 세요. 깊이 1 에서 시작하는 토큰의 첫 낱말만 인자예요.
 *
 * ⚠️ **작은따옴표는 «항상» 이스케이프가 아니에요.** ICU 의 기본 모드(DOUBLE_OPTIONAL)에서
 * `'` 는 뒤에 `{`·`}`·`#` 가 올 때만 이스케이프를 시작하고, `''` 는 리터럴 따옴표이고,
 * 그 밖의 `'` 는 그냥 아포스트로피 문자예요.
 *
 * 이 함수의 첫 판은 `'` 를 만나면 무조건 다음 `'` 까지 건너뛰었어요. 한국어 카탈로그에서는
 * 아무 문제가 없었는데, 영어를 넣자마자 `Couldn't find version {version}.` 의 `'` 가
 * 이스케이프로 읽혀 `{version}` 이 스킵 구간에 들어갔어요 — 정상 문장 7건을 결함으로
 * 보고했어요(2026-09-09). 계측기가 틀리면 실물이 아니라 계측기를 고치는 게 맞아요.
 */
export function icuArguments(message: string): Set<string> {
  const args = new Set<string>();
  let depth = 0;
  let token: string | null = null;

  for (let i = 0; i < message.length; i += 1) {
    const ch = message[i];
    if (ch === "'") {
      const next = message[i + 1];
      if (next === "'") {
        // `''` — 리터럴 작은따옴표 한 개. 한 글자로 소비해요.
        i += 1;
        continue;
      }
      if (next === "{" || next === "}" || next === "#") {
        // 이스케이프 시작. 닫는 `'` 까지가 리터럴이에요. 닫히지 않으면 문장 끝까지 리터럴.
        const close = message.indexOf("'", i + 1);
        if (close === -1) break;
        i = close;
        continue;
      }
      // 그냥 아포스트로피 — `Couldn't`, `doesn't`. 아무것도 건너뛰지 않아요.
      continue;
    }
    if (ch === "{") {
      depth += 1;
      if (depth === 1) token = "";
      continue;
    }
    if (ch === "}") {
      if (depth === 1 && token !== null) {
        const name = token.split(",")[0].trim();
        if (name && !name.startsWith("#")) args.add(name);
        token = null;
      }
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 1 && token !== null) {
      // 인자 이름은 첫 쉼표 앞까지예요. 그 뒤(plural 분기 등)는 안 봐요.
      if (token.includes(",")) continue;
      token += ch;
    }
  }
  return args;
}

/**
 * `ko` 를 기준으로 `en` 카탈로그를 검사해요.
 *
 * 기준을 ko 로 잡은 이유 — 지금 화면의 문구가 한국어이고, en 은 그것을 옮긴 것이에요.
 * 즉 ko 가 «있어야 할 키의 목록» 이에요. 반대로 en 에만 있는 키는 ko 를 빠뜨린 것이라
 * `extra` 로 따로 보고해요(둘 다 결함이지만 원인이 달라요).
 */
export function findParityFindings(
  ko: CatalogTree,
  en: CatalogTree,
  namespace: string,
): ParityFinding[] {
  const findings: ParityFinding[] = [];
  const flatKo = flatten(ko);
  const flatEn = flatten(en);
  const label = (key: string) => `${namespace}.${key}`;

  for (const [key, koValue] of flatKo) {
    if (!flatEn.has(key)) {
      findings.push({ kind: "missing", key: label(key), detail: "en 카탈로그에 이 키가 없어요" });
      continue;
    }
    const enValue = flatEn.get(key);

    if (typeof koValue !== typeof enValue) {
      findings.push({
        kind: "type",
        key: label(key),
        detail: `타입이 달라요 — ko=${typeof koValue}, en=${typeof enValue}`,
      });
      continue;
    }
    if (typeof koValue !== "string" || typeof enValue !== "string") continue;

    if (koValue.trim() === "") {
      findings.push({ kind: "empty", key: label(key), detail: "ko 값이 비어 있어요" });
    }
    if (enValue.trim() === "") {
      findings.push({ kind: "empty", key: label(key), detail: "en 값이 비어 있어요" });
      continue;
    }
    if (HANGUL.test(enValue)) {
      findings.push({
        kind: "untranslated",
        key: label(key),
        detail: `en 값에 한글이 남아 있어요: ${enValue.slice(0, 60)}`,
      });
    }

    const koArgs = icuArguments(koValue);
    const enArgs = icuArguments(enValue);
    const onlyKo = [...koArgs].filter((a) => !enArgs.has(a));
    const onlyEn = [...enArgs].filter((a) => !koArgs.has(a));
    if (onlyKo.length > 0 || onlyEn.length > 0) {
      findings.push({
        kind: "placeholder",
        key: label(key),
        detail: `ICU 인자가 어긋나요 — ko 전용 [${onlyKo.join(", ")}], en 전용 [${onlyEn.join(", ")}]`,
      });
    }
  }

  for (const key of flatEn.keys()) {
    if (!flatKo.has(key)) {
      findings.push({ kind: "extra", key: label(key), detail: "ko 카탈로그에 이 키가 없어요" });
    }
  }

  return findings;
}
