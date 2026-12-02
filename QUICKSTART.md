# QUICKSTART

의존성 설치, 테스트, CDK 합성 및 로컬 서버 실행 절차입니다.

## 준비물

| 도구 | 버전 | 쓰는 곳 |
| --- | --- | --- |
| Python | 3.12 | `api/` |
| [uv](https://docs.astral.sh/uv/) | 최신 | `api/` 의존성·실행 |
| Node.js | 22 권장, 최소 20.9.0 | `web/`, `infra/` |
| AWS CDK CLI | v2 | `infra/` |
| Docker | 데몬 실행 중 | 포털 이미지 빌드, Python asset의 Docker bundling fallback |

AWS 조회를 수행하는 합성은 해당 조회 권한을 가진 크리덴셜 필요. 배포 권한은 별도 필요.
기본 리전은 `us-east-1`입니다. 리전 기반 리소스를 같은 리전에 구성합니다.
이미지 에셋 빌드 및 Python bundling에는 의존성 다운로드를 위한 네트워크 접근도 필요.

AWS Agent Registry의 [공개 preview 안내](https://aws.amazon.com/blogs/machine-learning/the-future-of-managing-agents-at-scale-aws-agent-registry-now-in-preview/)에
`us-east-1`이 포함됩니다. 대상 계정에 Agent Registry 접근 권한을 준비하세요.
개념·생성 절차는 [공식 Registry 문서](https://docs.aws.amazon.com/help-panel/bedrock-agentcore/latest/console/hp-registry.html) 참조.

## 1. 의존성 설치

```bash
cd "$(git rev-parse --show-toplevel)"
(cd api && uv sync --frozen --extra dev --extra aws)
(cd web && npm ci)
(cd infra && npm ci)
```

각 명령의 작업 디렉터리는 괄호 안에서만 변경되므로 실행 후 저장소 루트 유지.

API는 `api/uv.lock`, Web과 Infra는 각 `package-lock.json`의 고정 버전을 사용합니다.
Agent Initializr는 직접·간접 의존성 버전과 SHA-256 해시가 고정된
`runtime-requirements.txt`를 생성물의 `requirements.txt`로 제공합니다.
패키지를 변경할 때는 선언과 lock 파일을 함께 갱신하고 테스트를 다시 실행하세요.

생성 Agent의 기본 콜백은 모델 응답, 추론 내용, 도구 입력을 로그에 기록하지 않습니다.
로그에는 도구 호출 횟수와 선언된 도구명만 기록하며, 응답은 A2A 응답 경로로 전달합니다.

소스 및 Runtime 버킷의 S3 접근 로그는 각 스택의 별도 비공개 버킷에 저장합니다.
로그 객체는 90일, 이전 버전은 30일 후 만료됩니다. 로그 버킷은 스택 삭제 시에도
보존되며, 로그 버킷 자체에는 재귀적인 접근 로그 생성을 설정하지 않습니다.

## 2. 검증

```bash
cd "$(git rev-parse --show-toplevel)"
(cd api && uv run --frozen ruff check .)
(cd web && npm run lint && npm run build -- --webpack)
(cd infra && npm run build)
api/.venv/bin/python -m pytest api/tests
(cd web && node --experimental-strip-types --test src/i18n/catalogParity.test.ts src/i18n/forbiddenClaims.test.ts src/lib/api/messageCode.test.ts src/lib/api/messageCodeWiring.test.ts)
(cd web && node --experimental-strip-types --test tests/request-readback.test.mjs)
(cd infra && TS_NODE_PREFER_TS_EXTS=true ./node_modules/.bin/ts-node scripts/test-public-scope.ts)
(cd infra && TS_NODE_PREFER_TS_EXTS=true ./node_modules/.bin/ts-node scripts/test-build-isolation.ts)
(cd infra && TS_NODE_PREFER_TS_EXTS=true ./node_modules/.bin/ts-node scripts/test-tooling-bundle.ts)
```

위 명령은 lint, 빌드, 단위 테스트 및 스택 합성 검사를 실행합니다.
Web 빌드의 인증 환경값은 `web/Dockerfile`의 빌드 placeholder 또는 환경 설정으로 제공합니다.

## 3. CDK 합성

CDK 앱에 대상 계정, 리전, Registry 및 Cognito 정보를 설정합니다.
아래 예제의 자리표시자를 대상 환경의 값으로 바꾸세요.

```bash
cd "$(git rev-parse --show-toplevel)/infra"

export CDK_DEFAULT_ACCOUNT=<12자리 계정번호>
export CDK_DEFAULT_REGION=us-east-1
export AGORA_DEPLOY_REGION=us-east-1

# 포털의 HTTPS origin. portal 역할에서는 루프백·미지정 주소를 거부.
export AGORA_WEB_BASE_URL=https://example.cloudfront.net

# AgoraIdentity 의 HumanCognitoClientId output
export AGORA_GATEWAY_HUMAN_CLIENT_IDS=<client id>

# Gateway 인바운드 발급자. 둘은 같은 풀을 가리켜야 함.
export AGORA_M2_OAUTH_COGNITO_USER_POOL_ID=us-east-1_xxxxxxxxx
export AGORA_M2_OAUTH_DISCOVERY_URL=https://cognito-idp.us-east-1.amazonaws.com/us-east-1_xxxxxxxxx/.well-known/openid-configuration

# Runtime 인가 Lambda 가 조회할 Registry 좌표
export AGORA_REGISTRY_ID=<registry id>
export AGORA_DEPLOY_COGNITO_DISCOVERY_URL=$AGORA_M2_OAUTH_DISCOVERY_URL
export AGORA_DEPLOY_COGNITO_CLIENT_ID=<workload client id>
export AGORA_DEPLOY_COGNITO_SCOPE=https://agora-m2-oauth-<stage>/invoke

npx cdk list -c stage=dev
npx cdk synth -c stage=dev
```

`AGORA_ROLE=portal`의 `AGORA_WEB_BASE_URL`은 HTTPS origin이어야 합니다.
사용자명·비밀번호, query, fragment를 포함하지 않으며, 루프백·미지정 IP와
비표준 숫자 IP 표기는 허용하지 않습니다.

스테이지는 CDK 컨텍스트로 전달합니다(`-c stage=dev`). 기본값은 `prod`입니다.

포털은 `infra/bin/portal-express.ts` 앱으로 별도 배포합니다.
설정 생성과 endpoint 연결은 [배포 설정](docs/bootstrap-prerequisites.md)을 확인하세요.

## 4. 로컬 실행

백엔드와 웹 양쪽 프로세스에 AWS 크리덴셜을 설정합니다.
웹의 BFF는 Cognito 로그인 정보를 확인하고 세션을 DynamoDB에 저장합니다.

```bash
cd "$(git rev-parse --show-toplevel)"
cp api/.env.example api/.env       # 값 채우기
cp web/.env.example web/.env.local # 값 채우기

# 별도 터미널에서 각각 실행
AWS_PROFILE=dev AWS_REGION=us-east-1 bash api/run-backend.sh # 포트 9100
AWS_PROFILE=dev AWS_REGION=us-east-1 AGORA_WEB_ALLOW_LOCAL_HTTP=true bash web/run-web.sh # 포트 3000
```

환경 파일을 이미 설정했다면 필요한 값만 확인하세요.
로컬 스크립트의 `AWS_REGION` 기본값은 `us-east-1`. 별도 환경의 명시값은 우선 적용되는 계약.
로컬 실행도 실제 AWS 리소스에 접근하므로 대상 계정·리소스 사전 확인 필요.

웹은 3000 번 포트로 기동. `AGORA_WEB_BASE_URL` 과 Cognito 콜백이 그 포트 기준.

`AGORA_WEB_ALLOW_LOCAL_HTTP=true`는 로컬 개발에서 loopback 주소의 HTTP만 허용합니다.
이 경우 `AGORA_WEB_BASE_URL`과 `AGORA_API_URL`에 `localhost`, `127.0.0.1` 또는
`[::1]`을 사용합니다. 배포 환경의 두 URL과 Cognito 도메인은 HTTPS origin으로 설정하며,
자격 증명 교환 요청의 리디렉션은 허용하지 않습니다.
로컬 SRP 로그아웃은 세션을 폐기한 뒤 `/login`으로 이동합니다.
Hosted UI를 사용하려면 해당 callback·logout URL을 Cognito 클라이언트에 등록해야 합니다.

로컬 백엔드는 기본적으로 배포 폴러를 실행하지 않습니다.
배포 작업을 시험할 환경은 `AGORA_DEPLOY_JOBS_TABLE`로 작업 테이블을 지정합니다.
Registry와 Identity 설정은 각 환경의 연결 대상에 맞춰 지정하세요.

## 5. 배포 설정 확인

Identity 리소스, Registry, source S3 CORS 및 포털 endpoint를
[배포 설정](docs/bootstrap-prerequisites.md)에 따라 구성합니다.

배포 전 확인 항목:

- Runtime 인가 Function URL의 `AuthType=AWS_IAM`과
  `AWS::Lambda::Permission`의 호출 주체·조건을 확인합니다.
- Gateway policy engine을 `ENFORCE`로 설정하고 REQUEST interceptor를 부착합니다.
## 환경변수 계약

두 부류.

`[S]` 는 공유 데이터·인프라 좌표. 로컬과 호스팅 포털이 같은 리소스를 가리키게 하는 값이고 CDK
output 에서 전달.

`[E]` 는 환경별 운영 정책. 프로세스별 소유 값이라 포털 배포로 복사되지 않고 `AgoraPortal`
스택이 명시적으로 주입.

`api/.env.example` 이 부류 표시와 함께 전체 목록 보유. 백엔드 변수는 `AGORA_*`, 브라우저 노출
변수는 `NEXT_PUBLIC_*` 접두어. 크리덴셜 원문은 Secrets Manager 또는 SSM 에 두고 소스·예시
파일에 미포함.
