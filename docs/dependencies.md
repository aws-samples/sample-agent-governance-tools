# 의존성과 라이선스

Agora의 실행 환경과 의존성은 아래 파일에서 관리합니다.

| 구성 | 의존성 선언 | 버전 고정 |
| --- | --- | --- |
| Python API | `api/pyproject.toml` | `api/uv.lock` |
| 웹·BFF | `web/package.json` | `web/package-lock.json` |
| CDK 인프라 | `infra/package.json` | `infra/package-lock.json` |
| 컨테이너 실행 환경 | `api/Dockerfile`, `web/Dockerfile` | 기본 이미지 digest와 OS release 설정 |
| Initializr 생성 프로젝트 | 생성된 `requirements.txt` | `api/src/agora/domains/playground/runtime-requirements.txt`의 버전과 SHA-256 해시 |

설치 명령은 [QUICKSTART](../QUICKSTART.md)에 있습니다. API 컨테이너는 Python 3.12와
Amazon Linux 2023 기반 이미지에서 `uv sync --frozen`으로 의존성을 설치합니다.
웹 컨테이너는 Node.js 24를 사용하며 npm lockfile에 따라 패키지를 설치합니다.

## 주요 라이브러리

API는 FastAPI·Uvicorn, JWT 검증을 위한 PyJWT, AWS SDK인 boto3를 사용합니다.
웹은 Next.js·React, 데이터 조회를 위한 SWR, 다국어 UI를 위한 next-intl을 사용합니다.
인프라는 AWS CDK와 constructs로 구성합니다.

Initializr가 생성한 Agent 프로젝트는 Strands Agents, Amazon Bedrock AgentCore SDK,
MCP 및 HTTP 클라이언트 라이브러리를 `requirements.txt`에 선언합니다. OpenTelemetry
API와 SDK는 검증된 `1.45.2`로 고정합니다. 직접·간접 의존성 전체가 정확한 버전과
SHA-256 해시로 고정되며, `--require-hashes`를 사용해 설치합니다.
직접 의존성을 갱신할 때는 `runtime-requirements.in`과 해시가 포함된 lock 파일을 함께
갱신하고 생성 프로젝트의 테스트를 실행합니다. 기본 callback 로그는 도구 횟수와
선언된 도구명만 기록하며 모델 응답·추론·도구 입력은 기록하지 않습니다.

## 라이선스 파일

저장소 소스의 라이선스는 [MIT No Attribution](../LICENSE)입니다.
제3자 구성 요소는 각 패키지에 포함된 라이선스와 저작권 고지를 따릅니다.
[THIRD-PARTY-LICENSES.md](../THIRD-PARTY-LICENSES.md)는 구성 요소의 라이선스 정보를
안내합니다.

배포할 소스·생성 프로젝트·컨테이너에는 해당 구성 요소의 `LICENSE`, `COPYING`,
`NOTICE` 등 필요한 고지 파일을 함께 보관합니다. 컨테이너 OS 패키지와 플랫폼별 바이너리는
Dockerfile 및 설치된 패키지의 라이선스 정보를 사용합니다.
