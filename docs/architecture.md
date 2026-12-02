# 아키텍처

Agora는 MCP·Agent·Skill의 등록과 검색, 소스 빌드·배포, Initializr 및 도구 권한 관리를
제공합니다. 기본 AWS 리전은 `us-east-1`입니다.

## 포털과 API

`infra/bin/portal-express.ts`는 `infra/lib/express-portal-stack.ts`를 사용해 웹/BFF와
API를 각각 ECS Express Gateway Service로 구성합니다. 웹 컨테이너는 3000번,
API 컨테이너는 9100번 포트를 사용합니다. HTTPS는 Express 로드밸런서에서 종료되고,
로드밸런서는 VPC 안의 컨테이너 포트로 요청을 전달합니다.

웹/BFF는 Cognito 로그인으로 생성한 서버측 세션을 DynamoDB에서 읽습니다. 브라우저는
동일 출처의 BFF로 API를 호출하며, BFF는 사용자 입력의 인증·신원 헤더를 정리한 뒤
세션의 access token을 API에 전달합니다. API는 토큰과 역할을 확인해 요청을 처리합니다.

서비스의 HTTPS origin은 `AGORA_API_URL`, `AGORA_WEB_BASE_URL`, Cognito의
callback/logout URL 및 source S3의 CORS 설정에 사용합니다.

## 구성 요소

| 구성 | 구현 | 역할 |
| --- | --- | --- |
| 웹·BFF | `web/src/app/api/backend/[...path]/route.ts` | 세션 인증과 API 요청 전달 |
| API | `api/src/agora/server.py` | 카탈로그·신원·등록 승인·배포 라우터 |
| 로그인·권한 원장 | `infra/lib/identity-stack.ts`, `api/src/agora/domains/identity/` | Cognito, AgentToolBinding, AccessGrant, 위임과 감사 기록 |
| 자산·소스 저장소 | `infra/lib/catalog-storage-stack.ts`, `api/src/agora/domains/catalog/` | Registry 자산 정보, S3 소스 버전과 manifest |
| 등록 정책 | `infra/lib/governance-storage-stack.ts`, `api/src/agora/domains/governance/` | 등록 승인, 반려, 카테고리, 중복 검토와 판정 기록 |
| 빌드 | `api/src/agora/domains/runtime/deploy/build_isolation.py` | job별 IAM 역할·출력 위치·이미지·로그 관리 |
| 배포 | `api/src/agora/domains/runtime/deploy/aws_adapter.py` | MCP Lambda와 AgentCore Runtime 생성·갱신 |
| 도구 호출 인가 | `api/src/agora/domains/identity/gateway_interceptor.py` | Gateway 요청의 위임·Agent 도구 승인·호출자 권한 확인 |
| 배포 상태 | `api/src/agora/domains/monitoring/` | 배포 메타데이터와 선언된 도구·관측된 도구의 대조 |

## 등록과 실행 흐름

1. 사용자가 Cognito로 로그인하면 BFF가 서버측 세션을 저장합니다.
2. API가 업로드 소스를 확정 snapshot으로 만들고 S3 VersionId·SHA-256으로 식별합니다.
3. 등록 정책이 자산의 Registry 상태를 결정합니다.
4. 게시자가 빌드를 요청하면 API가 영속 예약을 생성하고 job 전용 CodeBuild 역할을 전달합니다.
5. API가 빌드 출력의 버전·digest를 확인하고 release artifact를 Lambda 또는 Runtime에 전달합니다.
6. Agent는 Bedrock 모델을 사용하고, 도구 호출은 AgentCore Gateway를 통과합니다.
   Gateway의 REQUEST interceptor와 정책 엔진이 호출에 필요한 권한을 확인합니다.

등록 정책의 기본값은 다음과 같습니다. 관리자가 설정 화면에서 변경할 수 있습니다.

| 설정 | 기본값 | 적용 대상 |
| --- | --- | --- |
| `auto_overlap_review` | ON | 등록 자산의 중복 검토 |
| `auto_approve_mcp_registration` | OFF | 새 MCP 등록 |
| `auto_approve_initializr_agents` | ON | 생성 출처가 확인된 새 Initializr Agent |

Initializr 자동 승인은 배포 검증 결과, 인증된 생성자의 서버 기록, 불변 source manifest의
파일 해시 및 소유자·버전 일치를 사용합니다. 승인 큐와 자동 등록 판정은 담당자 정보,
감사 의도 기록, 레코드별 claim 및 Registry 상태 재조회를 사용합니다.
`PATCH /api/assets/{record_id}/status`는 관리자의 직접 상태 변경 경로이며,
`APPROVED` 전이 시 담당자 정보를 확인하고 Registry 상태를 변경합니다.

도구 호출 권한은 등록 정책과 별도로 관리합니다. AgentToolBinding은 Agent가 사용할
도구와 버전을 지정하고, AccessGrant는 호출 주체의 도구 접근을 지정합니다.

## 인증과 실행 권한

Runtime 인가 Lambda는 [전용 실행 역할](runtime-authorization-permissions.md)을 사용해
Registry·원장을 읽고 nonce·감사 기록을 저장합니다. CodeBuild job, MCP Lambda,
Agent Runtime 및 포털 API는 각각의 실행 역할로 AWS 자원에 접근합니다.

per-agent 역할은 자기 artifact의 S3 키 또는 ECR 저장소를 읽도록 구성합니다.
Runtime 갱신 중에는 실행에 필요한 artifact들을 유지하고, 새 Runtime이 READY에 도달하면
역할 정책을 새 artifact 범위로 정리합니다. MCP Lambda 이름은 `agora-mcp-<stage>-`
접두어를 사용합니다.

Cognito 토큰 및 AgentCore HTTP 전송기는 HTTPS와 public unicast 목적지를 사용합니다.
API 요청의 브라우저 진입점은 인증된 BFF입니다.

## 데이터 보존

| 데이터 | 설정 |
| --- | --- |
| source S3 | Versioning, prod Object Lock 3650일, noncurrent version 90일 |
| 임시 빌드 출력 | 7일 |
| job 로그 | 생성 시 30일 |
| 포털 로그 | 7일 |
| Runtime 원본 telemetry | 배포 경로에서 30일 |
| 최종 release·ECR·빌드 기록 | 참조 관계를 확인하는 정리 절차로 관리 |

Object Lock 보존 중인 소스 객체는 보존 정책에 따라 유지됩니다. 실행 로그의 IAM 접근과
보존 기간은 저장하는 프롬프트·도구 결과의 데이터 운영 정책에 맞춰 설정합니다.

설치 입력과 서비스 연결은 [배포 전제 조건](bootstrap-prerequisites.md),
job별 보존·복구·정리는 [빌드 운영 안내](build-operations.md)를 참고하세요.
