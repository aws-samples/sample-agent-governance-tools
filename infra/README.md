# Agora Infra (CDK)

Agora의 AWS 리소스를 정의하는 TypeScript CDK 프로젝트입니다. 기본 배포 리전은
`us-east-1`이며, 애플리케이션 스택은 `AGORA_DEPLOY_REGION` 설정을 공유합니다.
스테이지는 CDK 컨텍스트 `stage`로 지정하며 기본값은 `prod`입니다.

## 스택 구성

| 스택 | 담당 |
| --- | --- |
| `AgoraCatalogStorage-<stage>` | source S3, catalog DynamoDB, API 실행 역할 |
| `AgoraIdentity-<stage>` | 사람용 Cognito 풀, `user`/`admin` 그룹, 웹 클라이언트, pre-token Lambda, Identity 원장 |
| `AgoraRuntimeDeploy-<stage>` | MCP·Agent 배포, CodeBuild, 실행 역할, permission boundary, workload Cognito M2M |
| `AgoraM2OAuthGateway-<stage>` | AgentCore Gateway, Cedar policy engine, REQUEST interceptor |
| `AgoraRuntimeAuthorization-<stage>` | Runtime 도구 호출 판정 Lambda와 Function URL |
| `AgoraGovernanceScanTools-<stage>` | 등록 승인, 중복 검토, 관리자 설정과 생성 소스 증명 저장소 |
| `ExpressPortalStack` | `bin/portal-express.ts` 앱의 웹·API ECS Express 서비스 |

## 설치와 배포

포털 이미지 빌드에는 Docker가 필요합니다. Python asset bundling은 로컬 `uv` 또는
Docker를 사용합니다. 배포할 계정·리전에 CDK bootstrap을 준비하고, Registry와
Cognito의 풀·클라이언트·discovery 좌표를 설정합니다.

설치, 빌드, 합성 및 로컬 실행 명령은 루트 [QUICKSTART.md](../QUICKSTART.md)를
따릅니다. 배포 준비, 포털 origin, 인증 callback, source S3 CORS와 스택 간 입력은
[배포 전제 조건](../docs/bootstrap-prerequisites.md)에서 확인하세요.

`package.json`의 `build`는 TypeScript 컴파일을, `check:cognito`는 선택한 스테이지의
도메인 설정과 AWS Cognito 도메인 대조를 수행합니다. AWS를 조회하거나 배포하는
작업에는 대상 계정의 자격증명이 필요합니다.

## Cognito 도메인

`lib/cognito-domain.ts`는 도메인 접두어를 `<base>-<stage>-<accountId>`로 파생합니다.
특정 접두어를 사용할 때는 `cognitoDomainPrefix:<purpose>:<stage>` 컨텍스트를 지정합니다.
포털의 로그인·로그아웃 callback과 Cognito의 허용 주소를 일치시키세요.

## Gateway 설정

기본값은 `m2OAuthGatewayMode=ENFORCE`, `m2OAuthInterceptor=on`입니다.
`LOG_ONLY`는 정책 관측용 모드이며, 세밀한 도구 권한 판정은 REQUEST interceptor를
사용합니다. 정책 모드와 interceptor 부착 설정을 함께 확인하세요.

CDK는 선택한 스택을 배포할 때도 앱을 합성하므로, 앱의 필수 환경변수를 먼저 설정해야 합니다.
Gateway Target 수, 정책 크기와 요청률은 대상 계정·리전의 현재 quota를 확인하세요.

## Runtime 인가

Runtime 인가 Function URL은 `AuthType=AWS_IAM`을 사용합니다. Agent Runtime 실행 역할에는
스테이지별 인가 함수의 `lambda:InvokeFunctionUrl`과 `lambda:InvokeFunction` 권한을
부여하며, 생성된 Agent는 요청을 SigV4로 서명합니다. Cognito M2M JWT는
`X-Agora-Workload-Token`으로 전달해 애플리케이션에서도 검증합니다.

이 스택에는 `AGORA_REGISTRY_ID`가 필요합니다. 출력 `RuntimeAuthorizationUrl`을 API의
`AGORA_RUNTIME_AUTHORIZATION_URL`로 설정하면 Agent 배포 시 Runtime 환경에 주입됩니다.
인가 Lambda는 API와 분리된 역할로 Registry·원장 읽기와 nonce·감사 쓰기를 수행합니다.
세부 권한은 [Runtime 인가 역할](../docs/runtime-authorization-permissions.md)을 참조하세요.

## Pre-token Lambda

Identity 스택의 `agora-perms-claim-<stage>`는 Cognito access token 발급 시 다음을 수행합니다.

1. 사용자의 활성·미만료 권한을 `perms` claim으로 인코딩합니다.
2. Gateway 입장 scope를 `scopesToAdd`에 추가합니다. 이 값과 Gateway의
   `allowedScopes`는 `m2OAuthInvokeScope(stage)` 헬퍼를 사용합니다.

사용자 키는 Cognito `sub`입니다. 함수는 Identity 테이블을 조회하며,
조회 또는 claim 인코딩이 실패하면 토큰 발급을 중단합니다.
