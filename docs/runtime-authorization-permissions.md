# Runtime 인가 Lambda의 권한

Runtime 인가 Lambda는 `api/src/agora/runtime_authorizer.py`의
`POST /internal/authorization/decide`를 제공합니다. CDK의
`infra/lib/runtime-authorization-stack.ts`가 전용 실행 역할과 Function URL을 구성하고,
`AGORA_AUTHORIZATION_MODE=agent_policy`를 설정합니다.

## 요청 처리

Function URL은 `AWS_IAM` 인증과 계정 principal 조건을 사용합니다. 호출자는 IAM 서명과
함께 Cognito workload token, Ed25519 요청 서명 및 요청에 필요한 위임 정보를 전달합니다.
인가 서비스는 Agent·MCP의 상태와 버전, AgentToolBinding, 위임 상태를 읽어 판정하고,
nonce 재사용을 확인한 뒤 허용·거부 감사 기록을 저장합니다.

Cognito JWT 검증은 issuer의 공개 JWKS를 HTTPS로 읽습니다. Registry 응답의 원본
설명과 메타데이터는 카탈로그 DynamoDB의 Aux 항목과 병합합니다.

## 실행 역할

실행 역할의 신뢰 주체는 `lambda.amazonaws.com`입니다. 역할 정책은 다음 작업과
리소스를 지정합니다.

| 호출 목적 | IAM action | 대상·조건 |
| --- | --- | --- |
| Agent·MCP 상태·버전 읽기 | 선택 namespace의 `GetRegistryRecord` | 지정 Registry의 ARN 범위 |
| 원본 descriptors·메타데이터 읽기 | `dynamodb:GetItem` | 카탈로그 테이블의 `AUX#*` partition |
| workload 공개키·도구 승인 읽기 | `dynamodb:GetItem` | Identity 테이블의 `AGENT#*` partition |
| 위임 유효성·회수 확인 | `dynamodb:GetItem` | Identity 테이블의 `DELEGATION#*` partition |
| nonce 재사용 방지 | `dynamodb:PutItem` | Identity 테이블의 `WORKLOAD#*` partition |
| 허용·거부 감사 기록 | `dynamodb:PutItem` | Identity 테이블의 `INVOCATION#*` partition |
| 함수 로그 그룹 생성 | `logs:CreateLogGroup` | `/aws/lambda/agora-runtime-authorizer-<stage>` |
| 로그 스트림·이벤트 쓰기 | `logs:CreateLogStream`, `logs:PutLogEvents` | 해당 로그 그룹의 `log-stream:*` |

DynamoDB 정책은 `dynamodb:LeadingKeys`에 `ForAllValues:StringLike`와 `Null=false`를
함께 적용합니다. 읽기와 쓰기의 partition 접두어를 각각 지정하며, nonce 저장은
조건부 쓰기로 처리합니다.

`AGORA_REGISTRY_ID`에는 대상 Registry의 정확한 ID를 설정합니다. namespace별 ARN은
다음과 같습니다.

| Namespace | 허용 ARN |
| --- | --- |
| `agent-registry` | `arn:<partition>:agent-registry:us-east-1:<account>:registry/<id>/record/*` |
| `bedrock-agentcore` | `arn:<partition>:bedrock-agentcore:us-east-1:<account>:registry/<id>` 및 그 `/record/*` |

API의 배포·사용자 관리 작업은 API 실행 역할을 사용합니다. Runtime 인가 Lambda에는
위 표의 원장 읽기, nonce·감사 쓰기 및 로그 작업을 위한 전용 정책을 연결합니다.

## 자격증명과 오류 처리

Cognito의 `token_use`는 공개 프로토콜 구분값입니다. 검증기는 `access`만 허용하며,
`id` 토큰은 서명과 issuer가 유효해도 호출 자격증명으로 허용하지 않습니다.

위임 방식의 STS 자격증명 브로커는 `prod`에서 실제 STS를 사용합니다.
그 외 stage의 기본 브로커는 자격증명 발급을 명시적으로 거부합니다.
오프라인 테스트에서는 테스트용 브로커를 직접 주입해야 합니다.
AgentCore Gateway의 OAuth 도구 호출은 이 STS 브로커와 별도의 경로입니다.

OAuth 응답의 토큰 형식과 유효기간을 검증한 뒤 캐시하며, 캐시 수명은 최대 한 시간입니다.
토큰 발급 실패 응답과 AgentCore 오류 원문은 사용자 응답이나 크기 제한 경고 로그에
그대로 기록하지 않습니다. 크기 제한과 HTTP 상태는 유지하며, 추가 진단에는 권한이 있는
운영자가 Agent 로그를 사용합니다.

## 내장 도구 정리 권한

Browser·Code Interpreter 생성은 API에서 비활성화되어 있으며, Portal 역할에는 해당
리소스나 로그 delivery의 생성·재태깅 권한을 부여하지 않습니다. CloudWatch Logs와
X-Ray의 계정 단위 리소스 정책을 변경할 권한도 부여하지 않습니다.

정리 작업은 현재 계정·리전 안에서 `agora:stage` 태그가 실행 stage와 일치하는
내장 도구와 delivery만 삭제할 수 있습니다. Delivery source는 추가로
`agora-browser-*` 또는 `agora-ci-*` 이름으로 제한합니다. 태그가 없거나 다른 stage인
리소스는 자동 정리 권한에 포함되지 않습니다.

## 설정 파일

- HTTP 진입점: `api/src/agora/runtime_authorizer.py`
- 인가 판정: `api/src/agora/domains/identity/authorization.py`
- 위임 판정: `api/src/agora/domains/identity/delegation.py`
- 원장 저장: `api/src/agora/domains/identity/dynamo_store.py`
- 역할과 Function URL: `infra/lib/runtime-authorization-stack.ts`

ARN 형식은 [AWS Agent Registry 서비스 인가 참조](https://docs.aws.amazon.com/service-authorization/latest/reference/list_agent-registry.html)를 참고하세요.
