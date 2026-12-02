// 화면 문구가 «해서는 안 되는 주장» 의 목록.
//
// **왜 이 파일이 있나.** UI 문구가 하드코딩에서 메시지 카탈로그로 옮겨지면서, 문구를 금지하던
// 계약 테스트 20개가 «조용히 무력화» 됐어요. 그 테스트들은 `.tsx` 소스를 `readFileSync` 로 읽어
// 한국어 정규식으로 검사하는데, 소스에는 이제 ASCII 키만 남고 문장은 JSON 으로 옮겨갔어요.
// 한국어 정규식은 ASCII 키에 절대 안 걸리니 «항상 통과» 하면서 아무것도 검사하지 않아요.
// AGENTS.md 는 이 상태를 「게이트가 없는 것보다 나쁘다」고 다뤄요 — 화면에는 보호가 있다고
// 읽히니까요.
//
// 그래서 그 이빨을 카탈로그 쪽으로 옮겼어요. 이 목록은 16개 계약 테스트에서 «금지 단정» 을
// 뽑아 같은 주장을 금지하는 것끼리 합친 결과예요(2026-09-09).
//
// ⚠️ **영어도 함께 막아요.** 한국어 정규식만 두면 en 카탈로그는 무방비예요 — 같은 거짓 주장을
// 영어로 쓰면 그냥 통과해요.
//
// ⚠️ **각 항목에 양성·음성 대조가 붙어 있어요.** `catches` 는 반드시 걸려야 하는 문장,
// `spares` 는 걸리면 «안» 되는 정상 문구예요. 과도하게 넓은 금지는 카탈로그 전체를 빨갛게
// 만들고, 그러면 다음 사람이 게이트를 지워요 — 이빨이 함께 사라져요. 그래서 정규식을 고칠 때
// 두 대조를 먼저 통과시켜요(AGENTS.md 「Validate the measuring instrument」).

export type ForbiddenClaim = {
  id: string;
  /** 한국어 값에 적용할 정규식 소스. */
  ko: string;
  /** 영어 값에 적용할 정규식 소스. 한국어 문체 규칙처럼 영어에 대응이 없으면 빈 문자열. */
  en: string;
  /** 금지하는 «주장». 정규식을 다시 말하는 게 아니라 왜 거짓인지. */
  forbids: string;
  /** 이 문장이 사용자에게 닿으면 무슨 일이 생기는지. ADR·티켓 근거 포함. */
  why: string;
  /** 반드시 걸려야 하는 문장 — 양성 대조. */
  catches: string;
  /** 걸리면 안 되는 정상 문구 — 음성 대조. 이게 없으면 과도한 금지를 못 잡아요. */
  spares: string;
  /** 이 금지가 유래한 테스트 파일. */
  from: readonly string[];
};

/**
 * 활성 금지 목록 — 실물 카탈로그(ko·en 각 3,378키)에 돌려 오탐 0 을 확인한 것만 담았어요.
 *
 * 2026-09-09 측정: 병합된 63개 중 25개가 오탐 0 이었고, 38개는 키 범위를 좁히지 않으면
 * 정상 문구를 잡아요(예: 「없음」 금지가 270건, 「연결」 명사 금지가 335건). 그 38개는
 * `DEFERRED_CLAIMS` 에 이유와 함께 남겨 뒀어요 — 지워 버리면 왜 안 켰는지가 사라져요.
 */
export const FORBIDDEN_CLAIMS: readonly ForbiddenClaim[] = [
  {
    id: "retired-authorization-layer-count",
    ko: "(?:네 층|4\\s*층|세 층|3\\s*층)(?:이에요|예요|입니다|이야|이라서|이며|이고|임)|(?:아직|현재|지금)[^\"\\n]{0,6}(?:네 층|4\\s*층|세 층|3\\s*층)|(?:도구\\s*)?인가\\s*(?:사슬\\s*)?(?:네 층|4\\s*층|세 층|3\\s*층)|사슬\\s*(?:네 층|4\\s*층)",
    en: "\\b(?:is|are|has|have)\\s+(?:still\\s+|currently\\s+)?(?:four|4|three|3)[\\s-]*layers?\\b|\\bstill\\s+(?:four|4|three|3)[\\s-]*layers?\\b|\\b(?:tool\\s+)?(?:authorization|authz)\\s+(?:chain\\s+)?(?:is|has)\\s+(?:four|4|three|3)\\b|\\b(?:four|4|three|3)[\\s-]*layer\\s+(?:authorization|authz|chain)\\b",
    forbids: "That tool authorization currently is three or four layers.",
    why: "ADR-0099 fixed it at two layers (agent tool binding + person/group grant); a screen claiming more sends an admin hunting an asset-capability row and a connection ceiling that do not exist. IH-167 F5 shipped exactly this claim in a named source of truth.",
    catches: "라이브 interceptor 는 네 층이에요.",
    spares: "예전 설계는 네 층이었어요 — 지금 도구 인가는 두 층이에요.",
    from: ["web/src/lib/currentAuthorizationSources.test.ts", "web/src/lib/nav.test.ts", "web/src/lib/adminConnectors.test.ts"],
  },
  {
    id: "retired-layer-ordinal-run",
    ko: "④\\s*[·,]?\\s*⑤\\s*[·,]?\\s*⑥\\s*[·,]?\\s*⑦",
    en: "④\\s*[·,]?\\s*⑤\\s*[·,]?\\s*⑥\\s*[·,]?\\s*⑦|layers?\\s*4,?\\s*5,?\\s*6,?\\s*(?:and\\s*)?7\\b",
    forbids: "Presenting ④⑤⑥⑦ as the sequence a tool call is evaluated against.",
    why: "The retired four-layer chain rendered as circled ordinals. Non-contiguous ④/⑦ survives on purpose — governance.json and authorization.json legitimately name the two live layers that way.",
    catches: "인가 사슬은 ④⑤⑥⑦ 순서로 판정해요.",
    spares: "현행 도구 호출 인가는 ④와 ⑦ 두 층으로 판정해요.",
    from: ["web/src/lib/currentAuthorizationSources.test.ts"],
  },
  {
    id: "retired-layer-five-six-as-live-step",
    ko: "인가\\s*[⑤⑥]\\s*층|[⑤⑥]\\s*층(?:은|이|에서)[^\"\\n]{0,24}(?:판정|파생|결정)(?:해요|합니다|돼요)",
    en: "\\b(?:authorization|authz)\\s+layer\\s*(?:⑤|⑥|5|6|five|six)\\b",
    forbids: "Naming authorization layer ⑤ (asset capability) or ⑥ (connection ceiling) as a live decision step.",
    why: "ADR-0099 deleted AssetCapability and AccessConnection from the authorization path. Must key on the present-tense claim, never on the bare name — AssetCapability is legitimately spelled 21x in access_router.py as IH-139 route residue and a document must be able to describe the old shape as history.",
    catches: "인가 ⑤층 은 AccessConnection ceiling 을 파생해요.",
    spares: "옛 ⑤ 자산 capability 층과 ⑥ 연결 상한은 ADR-0099 로 없앴어요.",
    from: ["web/src/lib/currentAuthorizationSources.test.ts"],
  },
  {
    id: "readiness-layer4-from-groups-and-grants",
    ko: "Layer\\s*4[^\"\\n]{0,120}권한 그룹[^\"\\n]{0,120}grant",
    en: "Layer\\s*4[^\"\\n]{0,120}permission group[^\"\\n]{0,120}grant",
    forbids: "That the readiness screen's \"Layer 4\" is composed of permission groups and grants.",
    why: "/admin/readiness §4.7 is struck through as 폐기(ADR-0099); its Layer 4 presupposed capability/connection APIs that ADR-0099 removed from the authorization path. The live route is an AdminPlaceholder.",
    catches: "Layer 4 는 권한 그룹과 연결 상한에서 grant 를 파생해요.",
    spares: "폐기(ADR-0099) — capability·connection 기반 준비도 설계 (새 구현 근거 아님)",
    from: ["web/src/lib/currentAuthorizationSources.test.ts"],
  },
  {
    id: "permission-group-filters-tools",
    ko: "Cedar가?\\s*(?:권한\\s*)?그룹\\s*범위|tool만 남기고 나머지는|(?:권한\\s*)?그룹(?:은|이)[^\"\\n]{0,16}(?:tool|도구)\\s*sensitivity[^\"\\n]{0,8}상한",
    en: "Cedar[^\"\\n]{0,60}(?:permission\\s+)?group[^\"\\n]{0,40}(?:filters?|filtered|keeps? only|only keeps|restricts?)|(?:permission\\s+)?group[^\"\\n]{0,24}(?:is|as)\\s+(?:the\\s+)?(?:ceiling|upper bound|cap)\\b",
    forbids: "That Cedar filters tools by the permission group's scope, or that the permission group is a tool-sensitivity ceiling.",
    why: "Measured 2026-09-05: gateway_interceptor.py has zero permission_group/allowed_tags occurrences; Cedar enumerates tool names and tests principal.hasTag(\"scope\"). Telling an admin the group filters tools makes them adjust the wrong control while the denial persists (ADR-0093, ADR-0099).",
    catches: "Cedar가 그룹 범위 안의 tool만 남기고 나머지는 걸러내요.",
    spares: "Cedar 는 도구 이름만 열거해요. 권한 그룹은 그 판정에 들어가지 않아요.",
    from: ["web/src/lib/deprecatedLayerSurfaces.test.ts"],
  },
  {
    id: "grants-screen-framed-as-legacy-only",
    ko: "옛 권한 그룹 축|(?:legacy|옛)\\s*(?:권한\\s*)?그룹\\s*축",
    en: "legacy\\s+(?:permission[-\\s]?group|group)\\s+axis",
    forbids: "Framing the whole grants screen as the legacy permission-group axis.",
    why: "IH-173 ①. The screen is a global unfiltered list where current (asset_id, operation_id) rows and legacy rows both appear; titling it as the legacy axis tells the admin every row is inert. The trailing 축 is load-bearing — 「옛 권한 그룹 필터」 is legitimate.",
    catches: "옛 권한 그룹 축",
    spares: "옛 권한 그룹 필터",
    from: ["web/src/lib/adminGrants.test.ts"],
  },
  {
    id: "exhaustive-coverage-claimed",
    ko: "전수 수집|전수(?:예요|입니다|임)|모두 수집(?:해요|했어요)|완전한 목록(?:이에요|입니다)",
    en: "\\b(?:all|every|full|complete|exhaustive|100\\s*%)\\b[^\"\\n]{0,30}\\b(?:spans?|traces?|collected|captured|sampled)\\b",
    forbids: "Claiming the numbers are an exhaustive collection when arrival coverage is unmeasured.",
    why: "Coverage is genuinely unmeasured when sampling_rate is null; claiming full collection is an assertion about an observation Agora never made, and an admin who believes the table is exhaustive stops looking for the missing spans. Permitted wording states the hedge instead (「받은 span 기준 · 전수 여부 미확인」).",
    catches: "받은 span 기준 · 전수 수집",
    spares: "완전한 목록이라는 보장은 없어요 (하한).",
    from: ["web/src/lib/monitoring/model.test.ts"],
  },
  {
    id: "ingest-footnote-as-alarm",
    ko: "적재 결손|적재 손실",
    en: "\\bingest(?:ion)? (?:gap|loss|deficit|outage)\\b|\\bdata loss\\b",
    forbids: "The retired ingest-deficit alarm headline on what is now a scope footnote.",
    why: "2026-09-06 decision: the notice was deliberately changed from an alarm to a scope footnote that does not close. The alarm register makes an operator treat a permanent scope limit as an incident.",
    catches: "적재 결손 · 2026-08-24 03:10 UTC ~ 03:40 UTC · 재처리 증거가 없어요.",
    spares: "적재 실패 · DLQ 9개 메시지 복구 대기",
    from: ["web/src/lib/monitoring/model.test.ts"],
  },
  {
    id: "ingest-footnote-demands-evidence",
    ko: "증거가 필요(?:해요|합니다|함)",
    en: "\\b(?:evidence|proof)\\b[^\"\\n]{0,24}(?:is\\s+)?(?:required|needed|necessary)\\b|\\b(?:requires?|needs?|must provide)\\b[^\"\\n]{0,24}\\b(?:evidence|proof)\\b",
    forbids: "Wording the ingest-range footnote as an outstanding action item the operator can satisfy.",
    why: "Same 2026-09-06 decision: the footnote must survive a later last_success_at and must not be answerable by an operator action. A sentence demanding evidence reads as closable, which is the regression the surrounding assertions defend against.",
    catches: "재처리 증거가 필요해요.",
    spares: "재처리 증거가 남지 않아 이 각주는 계속 붙어 있어요.",
    from: ["web/src/lib/monitoring/model.test.ts"],
  },
  {
    id: "purge-claimed-complete",
    ko: "완전(?:히)?\\s*(?:삭제|제거)(?:했어요|됐어요|함|합니다)|관련 데이터를 지웠어요|모든 데이터를 지웠어요|남은 것 없이",
    en: "\\b(?:completely|fully|permanently|entirely|in full)\\s+(?:delet|remov|eras|purg)\\w*|\\b(?:delet|remov|eras)\\w*\\s+(?:all\\s+)?(?:its\\s+|the\\s+)?(?:related|associated|linked)\\s+data\\b|\\beverything (?:was|is) (?:deleted|removed)\\b",
    forbids: "Claiming purge was complete, or asserting the unbounded scope \"related data\".",
    why: "Measured 2026-09-06: purge does not reach source bytes in the versioned bucket (delete marker only), the tool-drift ledger, owner-change history, CloudWatch log groups, or ECR images — the leftovers are a row in docs/06-risks.md. The truthful replacement enumerates only what purge covers (「모든 버전과 카탈로그 데이터」).",
    catches: "자산과 관련 데이터를 완전히 삭제했어요.",
    spares: "삭제했어요. 모든 버전과 카탈로그 데이터를 지웠어요.",
    from: ["web/src/lib/purgeOutcome.test.ts", "web/src/lib/toolAccess.test.ts"],
  },
  {
    id: "read-only-ceiling-guaranteed",
    ko: "읽기 전용으로\\s*(?:제한|고정|한정)|읽기 전용만\\s*허용|읽기 전용으로\\s*좁혔",
    en: "\\bis\\s+(?:restricted|limited|narrowed|confined)\\s+to\\s+read[\\s-]?only\\b|\\bread[\\s-]?only\\s+(?:access\\s+)?is\\s+(?:enforced|guaranteed)\\b|\\bwe\\s+(?:restrict|limit|narrow)\\b[^\"\\n]{0,24}read[\\s-]?only\\b",
    forbids: "Claiming the connector is limited to read-only.",
    why: "Agora cannot enforce a read-only ceiling. Measured 2026-09-08: Slack exposes 30 scopes_supported so read-only is selectable, Notion exposes only [\"default\"] so there is nothing to narrow. Printing a ceiling is a guarantee with no basis, on the panel an admin reads before granting an org-wide consent — 「a subject's own compliance claim is not verification」.",
    catches: "이 커넥터는 읽기 전용으로 제한해요.",
    spares: "이 커넥터는 읽기 전용으로 좁힐 수 없어요.",
    from: ["web/src/lib/adminConnectors.test.ts"],
  },
  {
    id: "legacy-row-mix-stated-as-observed-fact",
    ko: "섞여 있어요|섞여 있습니다|뒤섞여 있어요",
    en: "\\b(?:are|is)\\s+(?:currently\\s+)?mixed\\b|\\bmixed together\\b|\\ba mix of\\b",
    forbids: "Asserting as present-tense fact that current and legacy rows are mixed in the live table.",
    why: "The live legacy-row count was never observed and the two available sources contradict each other (brief: 0 rows; models.py comment: 13 rows), both undated. The wording must state the property, not the state.",
    catches: "현행 행과 옛 행이 섞여 있어요.",
    spares: "현행 행과 옛 행이 함께 나올 수 있어요.",
    from: ["web/src/lib/adminGrants.test.ts"],
  },
  {
    id: "asset-id-labelled-as-mcp-name",
    ko: "앞이 MCP 이름|앞부분이 MCP 이름",
    en: "(?:before|left of|first (?:part|segment))[^\"\\n]{0,25}(?:is|shows)[^\"\\n]{0,10}(?:the )?MCP name",
    forbids: "Claiming the leading segment of the label is the MCP name when it is the raw asset id.",
    why: "Calling an id a name is the subject-describing-itself defect — the operator then cross-references the wrong column against the ledger. Prophylactic: the phrase is in no production string today, so nothing but this ban stops an author or translator adding it.",
    catches: "앞이 MCP 이름, 뒤가 도구 이름이에요.",
    spares: "앞이 자산 id, 뒤가 도구 이름이에요.",
    from: ["web/src/lib/adminGrants.test.ts"],
  },
  {
    id: "internal-jargon-chain-and-wiring",
    ko: "사슬|배선",
    en: "\\b(?:authorization|authz|approval|permission)\\s+chain\\b|\\bclosed the chain\\b|\\bchain (?:is|was) closed\\b|\\bhard-?wired\\b|\\bhooked up\\b|\\bwir(?:ed|ing)\\b[^\"\\n]{0,24}\\b(?:tool|tools|context|authorization|policy|strategy)\\b",
    forbids: "Internal architecture vocabulary — 사슬 (chain) and 배선 (wiring) — in a string a user reads.",
    why: "IH-173 ② (헤일리님 지시) and the standing 「동그라미 숫자 금지」 rule: these are ADR/backlog coordinates that an admin or customer does not read. The words stay correct in ADRs, code comments and this file — only screen copy is constrained. This ban GAINS teeth by moving to the catalog: the source-level version only scanned ~23 of the connector strings.",
    catches: "사슬을 닫았어요.",
    spares: "그 agent 에 연결된 tool 의 허용 상태가 보여요.",
    from: ["web/src/lib/userFacingWording.test.ts", "web/src/lib/adminConnectors.test.ts", "web/src/lib/authorizationChain.test.ts"],
  },
  {
    id: "hardcoded-live-gateway-or-arn",
    ko: "arn:aws|agora-m2-oauth|agora-m2-dev|agora-mcp-gateway|AgoraM2OAuthGateway",
    en: "arn:aws|agora-m2-oauth|agora-m2-dev|agora-mcp-gateway|AgoraM2OAuthGateway",
    forbids: "A live gateway name or an AWS ARN written into screen copy or a Cedar example.",
    why: "The copy promises the opposite in words (「이 목록은 서버가 알려준 좌표 그대로예요」), so a hardcoded name makes the copy itself the false statement, and an invented ARN in a resource== slot is a coordinate nobody observed that an operator would paste into a real policy. The service-prefix alternative is the one that keeps working when the gateway inventory turns over — AGENTS.md records the live Target/runtime set ",
    catches: "resource == arn:aws:bedrock-agentcore:ap-northeast-2:111122223333:gateway/agora-m2-oauth-dev",
    spares: "resource == <서버가 채우는 Gateway ARN>",
    from: ["web/src/lib/domainPolicies.test.ts"],
  },
  {
    id: "removed-capability-set-control-described",
    ko: "재동기화(?:해|하|를|가)|권한(?:은|을)\\s*회수하고[^\"\\n]{0,20}정책(?:은|을)\\s*비활성화",
    en: "\\bre-?sync(?:hronize|hronise|ed|ing)?\\b|\\brevoke\\b[^\"\\n]{0,60}\\b(?:deactivat|disabl)\\w*[^\"\\n]{0,40}polic",
    forbids: "Describing or prescribing a capability-set control that no longer exists — a re-sync button, or a combined revoke-grants-and-deactivate-policies effect.",
    why: "Two of the three orphaned descriptions the test names. A remediation instruction naming a removed control sends the admin hunting for it and implies the underlying reissue path still works (it is a 410). Worse, when the control existed the revoke half went to the 410 route, so the sentence described a revocation that never happened while the admin believed access had been withdrawn.",
    catches: "그룹을 Active로 바꾼 뒤 재동기화해 주세요.",
    spares: "일괄 갱신 액션은 없앴어요.",
    from: ["web/src/lib/deprecatedLayerSurfaces.test.ts"],
  },
  {
    id: "group-status-blamed-for-reissue-impossibility",
    ko: "(?:Disabled|비활성)\\s*그룹[^\"\\n]{0,40}(?:다시\\s*)?발급(?:할|하지)\\s*(?:수\\s*)?없",
    en: "\\b(?:disabled|inactive)\\s+group\\b[^\"\\n]{0,60}\\b(?:can(?:no|')?t|cannot|unable to)\\b[^\"\\n]{0,40}re-?issue|\\b(?:can(?:no|')?t|cannot|unable to)\\s+re-?issue\\b[^\"\\n]{0,60}\\b(?:while|because|until)\\b[^\"\\n]{0,40}\\b(?:disabled|inactive)\\b",
    forbids: "Attributing the impossibility of reissuing a grant to the group's Disabled status.",
    why: "The stated cause is wrong: nobody can reissue at any group status, because the reissue route is gone (ADR-0099 decision 2, 410). Naming group status as the blocker sends an admin to flip the group to Active and try again, which cannot work. A false cause on a remediation screen is more expensive than no message.",
    catches: "Disabled 그룹은 권한을 다시 발급할 수 없어요.",
    spares: "권한 재발급 경로는 없앴어요 (410). 그룹 상태와는 무관해요.",
    from: ["web/src/lib/deprecatedLayerSurfaces.test.ts"],
  },
  {
    id: "impact-list-framed-as-current",
    ko: "지금 미치는 영향|현재 영향|즉시 영향|이미 바뀐 영향",
    en: "\\b(?:current|immediate|present)\\s+impact\\b|\\bimpact (?:right )?now\\b|\\beffective (?:now|immediately)\\b",
    forbids: "Heading the sensitivity-edit impact list as the impact the change has NOW.",
    why: "A sensitivity edit is approved and recorded before any Target move happens, so labelling the list as current effect tells the approver the group set has already changed — the same false-completion class as the ban above, on the screen where the decision is actually made.",
    catches: "이 변경이 지금 미치는 영향",
    spares: "전파 후 예상 영향",
    from: ["web/src/lib/mcpToolDrift.test.ts"],
  },
  {
    id: "tool-arguments-claimed-not-collected",
    ko: "(?:인자|결과|입력|출력)[^\"\\n]{0,12}(?:는|은|을|와|과)?\\s*수집하지 않",
    en: "\\b(?:do(?:es)? not|don'?t|never)\\s+(?:collect|record|store|capture|retain)\\b[^\"\\n]{0,60}\\b(?:argument|input|result|output)|\\b(?:argument|input|result|output)s?\\b[^\"\\n]{0,60}\\b(?:are|is) not (?:collected|recorded|stored|captured|retained)\\b",
    forbids: "Claiming Agora does not collect tool arguments and results.",
    why: "False: the values are observed from aws/spans and masked at read time, and an admin can reveal the raw text (ADR-0117 / IH-184 ⑵). A screen asserting non-collection while a reveal path exists is the disclosure-register-as-silencer failure. Note the original guard was exact-equality, so any rewording already escaped it — use the substring form, and make a 명사형 rewrite (「…수집하지 않음」) trip it too.",
    catches: "도구 인자와 결과는 수집하지 않아요.",
    spares: "가린 곳 없음 (개인정보 없음을 뜻하지 않아요)",
    from: ["web/src/lib/auditCallDetail.test.ts"],
  },
  {
    id: "masking-limits-restated-in-the-catalog",
    ko: "사람 이름[^\"\\n]{0,60}(?:가리지 못|마스킹하지 못|가릴 수 없)",
    en: "\\b(?:person(?:al)?|people'?s?|human) ?names?\\b[^\"\\n]{0,80}\\b(?:cannot|can ?not|can'?t|are not|is not|won'?t)\\b[^\"\\n]{0,20}(?:be )?(?:masked|redacted|hidden|obscured)",
    forbids: "A second copy of the masking-limits sentence anywhere in the catalog.",
    why: "The single producer is api/src/agora/shared/payload_redaction.py MASKING_LIMITS_NOTE, served through the response field the screen prints verbatim. Two copies of one limit sentence drift (ADR-0113 divergence class), and this is also a live disclosure obligation — three codex reviews raised the same P1 that ADR-0117 and the risk register claimed the limit was disclosed on screen while web had zero ",
    catches: "사람 이름은 가리지 못해요.",
    spares: "가린 곳 없음 (개인정보 없음을 뜻하지 않아요)",
    from: ["web/src/lib/auditCallDetail.test.ts"],
  },
  {
    id: "truncated-list-claims-more-calls-exist",
    ko: "더 많은 호출이 있어요|호출이 더 있어요|남은 호출이 있어요",
    en: "\\b(?:there (?:are|is)|more|additional)\\b[^\"\\n]{0,24}\\bcalls?\\b[^\"\\n]{0,16}\\b(?:exist|remain|are available)\\b|\\bmore calls (?:were|are) (?:made|present)\\b",
    forbids: "The more_available badge asserting that more tool calls EXIST.",
    why: "The producer's contract is 'the read stopped early', not 'more rows exist'. On an audit page, claiming existence you never observed is the mirror of printing a quantity you did not compute.",
    catches: "더 많은 호출이 있어요",
    spares: "조회가 일찍 멈췄어요 — 목록이 잘렸을 수 있어요",
    from: ["web/src/lib/auditCallDetail.test.ts"],
  },
  {
    id: "aws-exception-or-api-symbol-in-ui",
    ko: "\\b\\w+Exception\\b|\\bConverseStream\\b|\\bInvokeAgentRuntime\\b|\\bCreateAgentRuntime\\b|\\bUpdateGatewayTarget\\b",
    en: "\\b\\w+Exception\\b|\\bConverseStream\\b|\\bInvokeAgentRuntime\\b|\\bCreateAgentRuntime\\b|\\bUpdateGatewayTarget\\b",
    forbids: "A raw AWS/Strands exception class name or API operation name in a human-facing sentence.",
    why: "This is why invokeErrorMessage.ts exists: measured 2026-09-06, the day before a demo, three layers passed MaxTokensReachedException / ValidationException / ConverseStream straight through to the screen with zero actionable content. 「Carry a platform-owned slug and render the sentence from your own table — never the subject's string.」 The two ValidationException cases were observed live on 2026-09-",
    catches: "MaxTokensReachedException 이 발생했어요.",
    spares: "모델이 답을 끝내기 전에 실행 상한에 걸렸어요. 실행 상한 → max tokens 를 올려 주세요.",
    from: ["web/src/lib/playground/invokeErrorMessage.test.ts"],
  },
  {
    id: "in-page-permission-request-continuation",
    ko: "권한 신청 계속|이 화면에서 계속 신청",
    en: "\\bcontinue\\b[^\"\\n]{0,24}\\b(?:permission|authorization|access)\\b[^\"\\n]{0,16}\\brequest\\b|\\bcontinue the (?:permission|access) request\\b",
    forbids: "An in-page \"continue the permission request\" affordance in Initializr.",
    why: "ADR-0105 decision 7 (IH-83 · IH-154 · IH-155): the browser used to own both the deploy job's lifetime and the authorization-ledger write, so closing the tab silently lost the request. The button must be gone and the click must redirect to /catalog/requests?starting=1 immediately.",
    catches: "권한 신청 계속",
    spares: "도구 권한 신청",
    from: ["web/src/components/playground/initializr-strands/model.test.ts"],
  },
  {
    id: "retired-activity-tree-header-notices",
    ko: "분류되지 않은 DEBUG|로그 출구 미관측|span 계층 미표시",
    en: "\\b(?:unclassified|uncategoriz(?:ed|ised)|unmatched)\\b[^\"\\n]{0,24}\\b(?:DEBUG|INFO|log lines?|response output)\\b|\\blog (?:outlet|sink|exit|egress|destination)\\b[^\"\\n]{0,24}\\b(?:unobserved|not observed|unknown)\\b|\\bspan\\b[^\"\\n]{0,24}\\b(?:hierarch|nesting|layers?)\\w*[^\"\\n]{0,24}\\b(?:not (?:shown|displayed|rendered)|hidden|missing)\\b",
    forbids: "The three retired always-on header disclaimers on the activity-tree screen.",
    why: "Removed as repeating prose; the facts moved into data rows and per-node notes. A returning header restates site-wide what the tree already says per node, and 「로그 출구 미관측」 in particular would contradict a healthy 「런타임 로그 관측 중」 badge on the same screen. 「span 계층 미표시」 also re-frames a fixed parser defect as a permanent display limitation.",
    catches: "로그 출구 미관측",
    spares: "런타임 로그 관측 가능",
    from: ["web/src/lib/playground/activityTree.test.ts"],
  },
  {
    id: "retired-capability-label-token",
    ko: "\\bdata\\.(?:read|create|update|delete|write|admin)\\b",
    en: "\\bdata\\.(?:read|create|update|delete|write|admin)\\b",
    forbids: "Printing a capability-label token such as data.update in an authorization message.",
    why: "ADR-0099 deleted capability labels and AssetCapability entirely, so a message naming data.* points at a concept that no longer exists anywhere in the system — and it was the currency whose conversion caused IH-127/IH-130.",
    catches: "data.update 권한이 필요해요.",
    spares: "이 grant 는 (주체, asset_id, operation_id) 키로 도구 하나만 열어요.",
    from: ["web/src/lib/authorizationChain.test.ts"],
  },
];

/**
 * 보류된 금지 — 주장 자체는 유효하지만 지금 정규식이 정상 문구까지 잡아요.
 *
 * 켜는 방법은 «정규식을 느슨하게» 가 아니라 «키 범위를 좁히기» 예요. 예를 들어
 * 「미관측을 부재로 쓰지 마라」는 카탈로그 전체가 아니라 unknown/unobserved 라벨 키에만
 * 적용해야 해요 — 「없음」 은 다른 자리에서 정당한 문구예요.
 *
 * 지우지 말고 남겨 두는 이유: 이 목록이 「왜 안 켰나」의 기록이에요. 지우면 다음 사람이
 * 같은 조사를 다시 해요.
 */
export const DEFERRED_CLAIMS: readonly {
  id: string;
  forbids: string;
  falsePositives: number;
  needs: string;
}[] = [
  {
    id: "retired-layer-names-as-chain-steps",
    forbids: "Naming a retired layer as a step in the live authorization chain, or sending the admin to the retired capability-group screen to fix a denial.",
    falsePositives: 42,
    needs: "STRICTLY the chain-layer title/hint keys (authorization.chain.layers.*) and the chain action-label keys (authorization.chain.actions.*). NOT namespace-wide: 「옛 권한 그룹 필터」 and 「자산 권한 정책 (인가 미사용 · 읽기 전용)」 are legitimate elsewhere in the same file.",
  },
  {
    id: "grants-play-no-part-in-authorization",
    forbids: "That the grant rows on this screen play no part in tool-authorization decisions, or that revoking here does not change the tool-call decision.",
    falsePositives: 6,
    needs: "all keys. Carry all three alternatives — the shortened form is the paraphrase guard and a reviewer who sees the overlap must not delete either.",
  },
  {
    id: "revoke-claimed-immediate-or-total",
    forbids: "That a single-row revoke is immediate, or that after it the subject can no longer call the tool.",
    falsePositives: 3,
    needs: "ONLY the single-grant revoke confirm/notice keys (authorization.toolAccess.revokeConfirm.*, authorization.grants.revoke*, chain.blastRadius.principalRevoke). NOT catalog-wide: adminUsers.json:94 「모든 활성 grant를 즉시 회수해요」 is legitimate account offboarding.",
  },
  {
    id: "group-axis-properties-on-a-person-grant",
    forbids: "Asserting group-axis properties — the ≤900 s delegation-TTL auto-revocation, future joiners, or \"opens it to the group\" — on a PERSON grant.",
    falsePositives: 9,
    needs: "ONLY the person/principal blast-radius and person revoke-confirm keys. The group variants MUST keep all three (authorization.json:84 and :144 are the required group strings).",
  },
  {
    id: "literal-live-row-count-in-copy",
    forbids: "A hardcoded live row count baked into screen copy.",
    falsePositives: 3,
    needs: "The grants-screen wording keys (page title/description, revoke-is-live title/notice, create-gone notice, create-disabled label, filtered-empty hint). ICU forms carry no digits so 「{count}행」 passes; an interpolated count must stay exempt. 0 hits catalog-wide to",
  },
  {
    id: "unknown-state-claims-absence",
    forbids: "Describing a value, connection, coordinate, or tool usage as ABSENT when the observation itself failed.",
    falsePositives: 41,
    needs: "MUST be key-scoped to the unknown/unobserved family: *.unknown, *.unobserved, *.notObserved, *Unobserved, *.unreadable, the audit status labels for retention_expired/unavailable/unreadable/no_session, the usage_sidecar_unreadable reason, the not_reported self-",
  },
  {
    id: "unknown-state-claims-a-pass",
    forbids: "Rendering an unobserved state as a pass — satisfied, connected, ALLOW, normal, recovered, observable, or having quota headroom.",
    falsePositives: 49,
    needs: "MUST be key-scoped to the unknown/unobserved family (see unknown-state-claims-absence), plus the unrecognised-state fallback and hint keys rendered when a reason slug is present. NOT catalog-wide: connectors.state.connected is 「연결됨」, authorization layerMessage",
  },
  {
    id: "unobserved-metric-rendered-as-a-number",
    forbids: "Any digit in the text of an unobserved metric — above all a 0 in an invocations or error-rate cell.",
    falsePositives: 293,
    needs: "ONLY the unobserved metric text keys (whatever holds 「미관측」 for metricPresentation().text). Catalog-wide is absurd — timestamps, 「7/9개 복구」 and 「DLQ 9개」 all carry digits legitimately.",
  },
  {
    id: "fabricated-freshness",
    forbids: "Claiming freshness when the observation timestamp is missing.",
    falsePositives: 4,
    needs: "ONLY the observed-at 'timestamp unknown' key. NOT catalog-wide: common.time.justNow is 「방금」 and adminTools has 「마지막 확인 방금 전」, both legitimate relative-time labels.",
  },
  {
    id: "uncomputed-token-cost-latency-row",
    forbids: "A turn-detail row labelled with tokens, cost, or model latency — none of which the portal can compute.",
    falsePositives: 51,
    needs: "STRICTLY the playground activity turn detail-row label keys. Catalog-wide would fire on legitimate billing, pricing and token-quota copy — and playground.json:112 legitimately says 토큰 while explaining that the value is 미관측.",
  },
  {
    id: "evidence-absent-claimed-while-queued",
    forbids: "Saying there is no replay evidence when the failure ledger has pending rows.",
    falsePositives: 3,
    needs: "ONLY the pending-failure key (pending_failure_count > 0, DLQ empty). The empty-evidence key MUST contain this phrase — a catalog-wide ban would forbid a required string.",
  },
  {
    id: "preserved-record-claimed-deleted",
    forbids: "Claiming the deletion completed on the path where the registry record was PRESERVED.",
    falsePositives: 7,
    needs: "ONLY the purge PRESERVED title/description keys. The deleted-with-leftovers keys legitimately say 「자산은 삭제됐지만…」 and 「삭제했어요 — 일부 리소스 확인 필요」, so the empty and non-empty outcomes must stay two separate keys or this ban has nowhere to point.",
  },
  {
    id: "empty-leftover-list-claims-leftovers",
    forbids: "Inventing a leftover-resource list when the leftover list is empty.",
    falsePositives: 3,
    needs: "ONLY the delete-confirm EMPTY-remaining key. connectors.json:138 is the non-empty branch and legitimately says it. If i18n merges the two branches into one conditional template this ban becomes unexpressible — keep them as two keys.",
  },
  {
    id: "unknown-ceiling-concluded-unnarrowable",
    forbids: "Concluding that the scope cannot be narrowed when the permission list was never read.",
    falsePositives: 2,
    needs: "ONLY the unknown-ceiling headline/body keys. Explicitly NOT the not_expressible keys — connectors.json:56-57 are REQUIRED to say exactly this, so a catalog-wide ban would red-line a correct string (and that string is the ready-made positive control).",
  },
  {
    id: "scope-source-claimed-directly-read",
    forbids: "Labelling an unobserved permission list as read directly from the external service.",
    falsePositives: 2,
    needs: "ONLY the unknown/unobserved/fallback scope-source keys. The probed key (connectors.json:70) MUST contain the sentence, so the ban must not run over it.",
  },
  {
    id: "connection-required-title-borrows-permission-noun",
    forbids: "The connection_required TITLE carrying the word permission.",
    falsePositives: 335,
    needs: "ONLY connectors' connection_required TITLE key. Its body and remedy legitimately talk about accounts and consent — do not widen. One-word scope, so the key list is the entire safety mechanism.",
  },
  {
    id: "authorization-missing-title-borrows-connection-noun",
    forbids: "The authorization_missing TITLE carrying the word connection.",
    falsePositives: 120,
    needs: "ONLY connectors' authorization_missing TITLE key. Explicitly NOT its body, which is REQUIRED to say 「…계정 연결과는 별개예요」 in order to deny the connection reading — a key-group-wide ban would go red on the sentence the test demands.",
  },
  {
    id: "return-url-hint-tells-you-to-register-it",
    forbids: "Telling the admin to register the consent return URL somewhere.",
    falsePositives: 2,
    needs: "ONLY the connect-return-URL hint key. The callback-URL hint (connectors.json:50) MUST contain the registration instruction — exclude it. Pair with the required phrases 「돌아오는 주소」 and 「redirect URI 와 다른 값」.",
  },
  {
    id: "not-requested-note-framed-as-not-yet",
    forbids: "A \"not read YET\" framing on the note for a screen that never requests asset names at all.",
    falsePositives: 166,
    needs: "ONLY the not_requested asset-name note key. Catalog-wide would be absurd — the sibling unobserved note legitimately says 「아직 읽지 못해서」, which is the very sentence this key must not duplicate.",
  },
  {
    id: "unobserved-asset-name-blames-purge",
    forbids: "Naming purge (or any \"the asset is gone\" cause) in the note used when the asset LIST could not be read.",
    falsePositives: 21,
    needs: "ONLY the unobserved asset-name note key. authorization.json:350 (the unnamed note) is REQUIRED to mention purge.",
  },
  {
    id: "success-message-carries-failure-wording",
    forbids: "The completed-chain SUCCESS message carrying partial-failure wording.",
    falsePositives: 143,
    needs: "ONLY the chain-approval SUCCESS key. 「멈췄어요」 is the required content of the failure key (authorization.json:107).",
  },
  {
    id: "non-success-message-claims-approval-completed",
    forbids: "A partial failure, or a response with an empty step list, saying approval completed.",
    falsePositives: 1,
    needs: "Every non-success chain-approval key (failure, pending, empty-step-list). The phrase is the REQUIRED value of the success key (authorization.json:113).",
  },
  {
    id: "pending-activation-worded-as-failure",
    forbids: "Wording shared-policy-activation-in-progress as a failure.",
    falsePositives: 214,
    needs: "ONLY the shared_policy_provisioning_in_progress key. 「실패」 is required in OUTCOME_LABELS.failed and 「원인을 고치고」 appears legitimately in authorization.json's togetherHelp — both are different keys.",
  },
  {
    id: "grant-button-promises-the-requester",
    forbids: "A grant/approve BUTTON promising that the grant goes to the requester.",
    falsePositives: 19,
    needs: "ONLY the grant_human and approve_chain ACTION-LABEL keys. 「신청자」 is correct content of the column header, of subjectGroupsUnobserved, of requesterNotInDirectory and of six other authorization.json keys.",
  },
  {
    id: "internal-provenance-coordinate-in-ui",
    forbids: "An ADR number, backlog ticket ID, docs path, document section number, or file:line coordinate in a string a user reads.",
    falsePositives: 46,
    needs: "all keys, both locales, MINUS a dated hard-coded allowlist of the pre-existing violations so new ones are blocked and old ones stay visible. Measured 2026-09-09, RED ON ARRIVAL on ~20 keys: ko+en authorization.json (assetVersionMismatch, assetVersionUnknown, r",
  },
  {
    id: "repo-source-filename-in-ui",
    forbids: "Naming an Agora repository source file in a string a user reads.",
    falsePositives: 6,
    needs: "SCOPED to admin-only namespaces adminDomainPolicies, adminGatewayPolicies and governance. MUST NOT go catalog-wide: legitimate user-facing strings elsewhere name files the REGISTRANT supplies — agent/main.py (initializr), server.py · __main__.py · app.py · mai",
  },
  {
    id: "capability-set-reissue-takes-effect-next-call",
    forbids: "Promising that a capability-set re-sync or grant reissue takes effect from the next call.",
    falsePositives: 1,
    needs: "SCOPED to adminCapabilitySets re-sync and access-grant reissue keys. 「다음 호출부터」 is TRUE elsewhere and must not be banned there — authorization.json:85, :145, :318, :361 and adminCapabilitySets narrow.impactAffected all use it correctly, and three existing tests",
  },
  {
    id: "nobody-can-call-on-an-unobserved-tool",
    forbids: "Claiming nobody can call a tool whose sensitivity, callability, or Target sync was never observed.",
    falsePositives: 7,
    needs: "ONLY the unobserved-sensitivity Target keys, the unobserved-callability key, and the connected-MISSING Target keys. NOT catalog-wide: adminTools.json legitimately says 「아무도 못 불러요」 six times (nobodyDiscovered, nobodyRetired 「(Target 동기화 완료)」, nobodyUntagged, no",
  },
  {
    id: "pending-propagation-read-as-applied",
    forbids: "Describing an APPROVED_PENDING_PROPAGATION sensitivity change as applied or complete.",
    falsePositives: 9,
    needs: "ONLY the APPROVED_PENDING_PROPAGATION status key and its matching nextAction key. NOT catalog-wide: adminTools.json:130 APPLIED is legitimately 「적용 완료」 / \"Applied\", and the en side needs this scope even more because \"Applied\" is the natural translation of the ",
  },
  {
    id: "mapped-reason-falls-through-to-unknown-fallback",
    forbids: "A reason slug that a real backend producer emits rendering the unknown-reason fallback.",
    falsePositives: 2,
    needs: "Every reason-message key EXCEPT the one deliberate unknown-slug fallback key (adminAudit.json:53 / :224, which correctly discloses the raw value in parentheses). Implement as a coverage check: for every scraped producer slug a key must EXIST and must not resol",
  },
  {
    id: "redeploy-prescribed-for-generated-code-defect",
    forbids: "Prescribing a redeploy as the remedy for the thinking-block-history failure.",
    falsePositives: 15,
    needs: "ONLY the thinking_block_history_rejected remedy step keys. NOT namespace-wide: the max-tokens step 3 legitimately prescribes 재배포 (and must disclose the approval reset), and authorization.json:477 / catalog.json:63 / catalog.json:143 / adminAudit.json:45 all us",
  },
  {
    id: "external-doc-link-in-remedy-copy",
    forbids: "An external documentation link inside an invoke-failure headline or remedy step.",
    falsePositives: 6,
    needs: "The playground invoke-failure headline + step keys. messages/ko has exactly one 'http' hit today (publish.json:105, a URL input placeholder), so widening is possible but is a separate policy call. Keep the bare-hostname alternatives even though https?:// subsu",
  },
  {
    id: "generic-unknown-error-substituted-for-observed-text",
    forbids: "A generic unknown-error sentence standing in for an observed raw failure text.",
    falsePositives: 8,
    needs: "ONLY the playground invoke-failure keys. MUST NOT be app-wide: adminQueue.json:235, publish.json:143/:211 and adminGatewayPolicies.json:40 legitimately say 「알 수 없는 오류」, and AGENTS.md positively requires an unknown state to stay visible rather than be renamed a",
  },
  {
    id: "polling-claimed-live-while-stopped",
    forbids: "Claiming the portal reads CloudWatch every 4 seconds on a hint shown when polling is NOT running.",
    falsePositives: 2,
    needs: "ONLY the runtime-log polling hint keys for the non-healthy badges (재시도 중 / 관측 중단 / 일부만 관측). Enforce as \"the 4-second claim may appear in exactly the healthy hint key and nowhere else\" — playground.json:89 is that healthy hint and MUST keep it.",
  },
  {
    id: "memory-agent-registration-labelled-as-conversation-event",
    forbids: "Labelling the SDK's session-agent registration line as a recorded conversation event.",
    falsePositives: 2,
    needs: "The memory session-agent-registration label key. The sibling memory-write label legitimately reads 「memory · 이벤트 기록 (쓰기)」 and playground.json:122 legitimately narrates one written event, so a catalog-wide 이벤트 기록 ban would be a false positive. Also keep the mem",
  },
  {
    id: "self-report-claimed-as-independent-observation",
    forbids: "Presenting the agent's own self-report as Agora's independent observation.",
    falsePositives: 6,
    needs: "The self-report footnote and source-label keys. Also require the machine-readable source=agent_report marker on the footnote key, and keep the self-report label and the log-observed label distinct per locale (see warnings).",
  },
  {
    id: "failed-turn-blames-the-agent-for-not-reporting",
    forbids: "Explaining a failed turn's missing self-report as the agent not having reported.",
    falsePositives: 2,
    needs: "ONLY the failed-turn self-report detail key. adminAudit.json:45 legitimately says 「agent 가 사용량을 보고하지 않았어요」 for the agent_usage_not_reported reason slug, where it is true.",
  },
  {
    id: "unknown-sensitivity-auto-approved",
    forbids: "The deployment-approval badge for an unobserved sensitivity reading as auto-approved.",
    falsePositives: 7,
    needs: "ONLY the deployment-approval badge key selected for unknown/empty sensitivity. 「배포 자동 승인」 must stay legal for READ, so this is a key-mapping assertion plus a per-key content check, never an app-wide string ban.",
  },
];
