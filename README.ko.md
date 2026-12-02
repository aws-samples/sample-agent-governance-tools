# Agora: Agent Governance Tools

[English](README.md) | [한국어](README.ko.md)

Agora는 Amazon Bedrock AgentCore를 사용해 AI Agent, Model Context Protocol(MCP)
도구, Skill의 등록·승인·배포·접근 권한을 관리하는 샘플 거버넌스 포털입니다.
공통 포털에서 Agent 자산을 공유하고 등록을 검토하며 도구 접근을 제어하는 구현 예시를 제공합니다.

`sample-agent-governance-tools`는 비프로덕션 환경에서 Agent 거버넌스의 사용 흐름과
통제 방식을 평가하려는 빌더를 위한 저장소입니다.

> 이 코드는 비프로덕션 용도의 샘플입니다. 배포 전에 조직의 보안·법무 담당자와 함께
> 보안, 규제 및 컴플라이언스 요구사항을 검토하세요.

## 주요 기능

| 기능 | 샘플 동작 |
| --- | --- |
| 자산 카탈로그 | 담당자 연락처와 소스 버전을 포함한 MCP 도구·Agent·Skill 등록 및 검색 |
| 등록 검토 | 관리자 승인 큐, 등록 정책 설정 및 중복 검토 |
| Agent Initializr | 의존성 버전이 고정된 Agent 소스 생성과 자동 등록 승인 대상의 생성 출처 검증 |
| 빌드·배포 | MCP 도구를 AWS Lambda와 AgentCore Gateway Target으로, Agent를 AgentCore Runtime으로 배포 |
| 도구 접근 제어 | Agent별 도구 승인과 사용자·그룹 접근 권한의 조합 |
| Playground | Agent 대화 및 실행 로그 조회 |
| 관리·감사 | 배포 상태 조회, 도구 구성 대조 및 호출 감사 기록 조회 |

## 아키텍처

기본 배포 리전은 `us-east-1`입니다. 웹과 API는 Amazon ECS Express Gateway Service로
호스팅하며, Registry·소스 저장소·Identity·Runtime·Gateway를 같은 리전에 구성합니다.

| 구성 요소 | 구현 및 역할 |
| --- | --- |
| 웹 포털·BFF | Next.js 16 기반 사용자·관리자 화면, Cognito 로그인, DynamoDB 서버측 세션 |
| 애플리케이션 API | FastAPI 기반 카탈로그·등록 검토·신원·배포·Playground·모니터링 처리 |
| 카탈로그·소스 저장소 | AWS Agent Registry, Amazon DynamoDB, Amazon S3 기반 자산 정보와 버전별 소스 snapshot |
| 빌드·배포 | AWS CodeBuild, Amazon ECR, job별 IAM 역할을 이용한 Lambda·AgentCore Runtime 배포 artifact 생성 |
| Agent 실행 | AgentCore Runtime에서 실행, Amazon Bedrock 모델 호출 및 AgentCore Gateway를 통한 도구 접근 |
| 도구 호출 인가 | Gateway REQUEST interceptor, DynamoDB Identity 원장 및 Cedar policy engine |
| Runtime 인가 | IAM 인증 Function URL을 사용하는 별도 Lambda 함수 |

일반적인 사용 순서는 다음과 같습니다.

1. 로그인 후 자산을 등록하거나 Initializr로 Agent를 생성합니다.
2. 소스 snapshot을 확정하고 등록 정책을 평가합니다.
3. 관리자 승인이 필요한 등록은 승인 큐에서 검토합니다.
4. MCP 도구 또는 Agent를 빌드·배포합니다.
5. Agent의 도구 승인과 호출자의 접근 권한을 구성합니다.
6. Playground에서 Agent를 호출하고 실행·감사 기록을 확인합니다.

구성 요소별 소스 경로와 데이터 흐름은 [아키텍처 문서](docs/architecture.md)를 참고하세요.

## 시작하기

### 사전 준비

| 항목 | 용도 |
| --- | --- |
| Python 3.12 및 [uv](https://docs.astral.sh/uv/) | Quickstart 기준 API 개발 환경 |
| Node.js 22 및 npm | 웹 포털과 인프라 도구 |
| AWS CDK CLI v2 | 인프라 합성 및 배포 |
| Docker 및 실행 중인 데몬 | 포털 이미지 빌드와 Python asset bundling fallback |
| 대상 환경의 AWS 자격증명 | 리소스 조회·배포 및 애플리케이션의 AWS 서비스 접근 |
| AWS Agent Registry 및 필요한 AgentCore·Bedrock 서비스 접근 권한 | 대상 계정·리전의 카탈로그·Runtime·Gateway·모델 사용 |

**로컬 실행도 AWS 리소스를 사용합니다.** API와 웹 BFF 양쪽에 AWS 자격증명이 필요하며,
BFF는 인증 세션을 DynamoDB에 저장합니다. 실행 전에 리소스와 연결 설정을 준비하세요.

### 설치 순서

1. [QUICKSTART.md](QUICKSTART.md)의 의존성 설치, lint, 빌드, 테스트, CDK 합성 및
   로컬 실행 명령을 따릅니다.
2. [배포 전제 조건](docs/bootstrap-prerequisites.md)에 따라 Foundation 리소스,
   Registry, Cognito 및 스택 의존성을 구성합니다.
3. [api/.env.example](api/.env.example)과 [web/.env.example](web/.env.example)을
   참고해 Quickstart에서 안내하는 로컬 설정 파일을 작성합니다.
   자격증명과 로컬 설정은 Git에 포함하지 마세요.
4. 포털·API origin, Cognito callback·logout URL, 소스 버킷의 CORS 설정을 일치시킵니다.
5. Quickstart에 따라 API와 웹 포털을 실행합니다. 기본 로컬 포트는 각각 `9100`, `3000`입니다.

애플리케이션 CDK 진입점은 `infra/bin/agora.ts`이며, 호스팅 포털은 별도
`infra/bin/portal-express.ts` 진입점을 사용합니다. 대상 스테이지를 `-c stage=dev`와
같이 명시하세요. CDK 스테이지 기본값은 `prod`입니다.

상세 설치·운영 문서는 현재 한글로 제공됩니다. 이 문서와 [README.md](README.md)는
동일한 개요를 한글·영문으로 제공합니다.

## 거버넌스 및 보안 동작

### 등록 정책

관리자는 `/admin/settings`에서 다음 설정을 관리합니다.

| 설정 | 기본값 | 적용 범위 |
| --- | --- | --- |
| 자동 중복 검토 | ON | 유사 자산 확인. 승인 상태를 직접 변경하는 기능과 별개 |
| MCP 등록 자동 승인 | OFF | 담당자 연락처가 등록된 새 MCP |
| Initializr Agent 자동 승인 | ON | 생성 출처와 소스가 일치하고 배포 검증을 통과했으며 담당자 연락처가 등록된 새 Agent |

자동 승인 조건에 해당하지 않는 소스와 재배포는 관리자 승인 큐에서 검토합니다.
자산 등록 승인과 도구 호출 권한은 별도로 관리합니다.
자세한 내용은 [등록 승인 설정](docs/mcp-registration-approval.md)을 참고하세요.

### 도구 호출 인가

| 확인 항목 | 판단 기준 |
| --- | --- |
| Agent 도구 승인 | 이 Agent가 해당 도구와 버전을 호출할 수 있는가? |
| 호출자 접근 권한 | 이 사용자 또는 그룹이 해당 자산의 작업을 호출할 수 있는가? |

Gateway REQUEST interceptor가 Identity 원장의 Agent 승인과 호출자 권한을 확인합니다.
필요한 승인이나 권한을 확인할 수 없으면 호출을 거부합니다. Cedar는 interceptor가
다시 작성한 요청을 평가합니다. 공유 정책은 도구 이름을 열거하고,
Agent별 권한 판정은 원장에서 처리합니다.

Gateway 기본 설정은 `ENFORCE` 모드와 REQUEST interceptor 활성화입니다.
`LOG_ONLY`는 정책 관측용이며, 도구 권한 강제에는 `ENFORCE`와 interceptor가 모두
필요합니다. Runtime 인가 요청은 `AWS_IAM` Function URL과 SigV4를 사용합니다.

## 저장소 구조

```text
api/          FastAPI 백엔드, Python 의존성 및 API 테스트
web/          Next.js 포털, BFF, 사용자 화면 및 관리자 콘솔
infra/        AWS CDK 앱 및 인프라 검증 스크립트
docs/         아키텍처, 설정, 운영 및 설계 결정
tests/        구성 요소 간 테스트 시나리오
```

API 도메인은 `api/src/agora/domains/`, 공용 계약과 의존성 조립은
`api/src/agora/shared/`에 있습니다.

## 문서 안내

아래 문서는 별도 표시가 없으면 한글로 제공됩니다.

| 문서 | 내용 |
| --- | --- |
| [Quickstart](QUICKSTART.md) | 설치, 빌드, lint, 테스트, 합성 및 로컬 실행 |
| [배포 전제 조건](docs/bootstrap-prerequisites.md) | 최초 설치, 필수 입력, 인증 및 endpoint 설정 |
| [아키텍처](docs/architecture.md) | 구성 요소, 등록·실행 흐름 및 보존 설정 |
| [인프라](infra/README.md) | CDK 스택, Gateway 설정 및 Runtime 인가 |
| [의존성](docs/dependencies.md) | 프로젝트 의존성 |
| [등록 승인](docs/mcp-registration-approval.md) | 등록 설정 및 복구 |
| [빌드 운영](docs/build-operations.md) | 빌드 수명주기, 복구, 보존 및 정리 |
| [소스 snapshot 설계](docs/adr/0035-version-bound-source-snapshots.md) | 소스 버전 관리 및 무결성 검사 |
| [Runtime 인가 권한](docs/runtime-authorization-permissions.md) | 인가 함수 역할 및 권한 |
| [기여 가이드 — 영문](CONTRIBUTING.md) | 개발 참여 및 보안 취약점 신고 |

## 비용 및 리소스 정리

샘플 배포와 사용에는 AWS 요금이 발생합니다. ECS Express, AgentCore Runtime·Gateway,
Bedrock 모델 호출, CodeBuild, ECR, S3, DynamoDB, CloudWatch 및 기타 생성 리소스의
사용량이 비용에 반영됩니다. 모델, 실행 시간, 저장량, 사용량과 리전에 따라 총액이
달라지므로 [AWS 요금 안내](https://aws.amazon.com/pricing/)를 확인하세요.

정리할 때는 포털에서 사용자 Agent와 MCP 자산을 먼저 삭제하고 관련 job의 종료를
확인합니다. 이후 포털·애플리케이션 스택을 의존성의 역순으로 제거합니다.
보존 설정된 리소스, Object Lock 객체, 이미지 및 로그는 스택 삭제 후에도 남아
요금이 발생할 수 있습니다. [빌드 운영 안내](docs/build-operations.md)와 리소스별
보존 설정에 따라 정리를 완료하세요.

## 기여 및 보안 취약점 신고

[기여 가이드](CONTRIBUTING.md)와 [행동 강령](CODE_OF_CONDUCT.md)을 참고하세요.
보안 취약점은 [AWS 취약점 신고 절차](https://aws.amazon.com/security/vulnerability-reporting/)로
제보하며, 공개 이슈나 Pull Request에 취약점 내용을 게시하지 마세요.

## 라이선스

이 샘플은 [MIT No Attribution(MIT-0)](LICENSE) 라이선스를 따릅니다.
제3자 구성 요소에는 각각의 라이선스가 적용됩니다.
[THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md)를 참고하세요.
