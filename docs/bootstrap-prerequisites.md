# 배포 전제 조건

Agora의 기본 배포 리전은 `us-east-1`이며, 포털은 ECS Express Gateway Service를
사용합니다. 배포 계정·리전과 해당 환경의 Cognito·Registry 식별자를 설정한 뒤
스택 사이의 연결을 구성합니다.

## Foundation과 애플리케이션 설정

첫 설치는 다음 순서로 구성합니다.

1. CDK context의 `foundationOnly=true`로 CatalogStorage와 Identity 스택을 구성합니다.
2. 생성된 Cognito와 Registry 리소스의 출력을 읽습니다.
3. 아래 입력에 대상 환경의 값을 설정하고 전체 애플리케이션 스택을 합성합니다.
4. 참조를 제공하는 스택의 CloudFormation export를 생성한 뒤 해당 값을 사용하는 스택을 배포합니다.

| 입력 | 값 |
| --- | --- |
| `AGORA_GATEWAY_HUMAN_CLIENT_IDS` | Gateway에서 사용하는 Cognito web client ID 목록 |
| `AGORA_M2_OAUTH_COGNITO_USER_POOL_ID` | Gateway authorizer의 Cognito User Pool ID |
| `AGORA_M2_OAUTH_DISCOVERY_URL` | 해당 User Pool의 OIDC discovery URL |
| `AGORA_REGISTRY_ID` | Runtime 인가에 사용할 Registry의 정확한 ID |

Cognito의 issuer·client·scope·callback 값은 동일 환경의 리소스를 가리켜야 합니다.
CDK는 스택 간 참조에 따라 CloudFormation export를 생성하므로, `--exclusively`로
배포할 때도 참조를 제공하는 스택의 export를 먼저 준비합니다.

## 합성본의 계정·리전·AZ

CDK CLI의 `synth`로 대상 계정·리전의 context 조회를 완료합니다. 직접 제공하는 AZ
context에는 대상 환경에서 조회한 실제 AZ 목록을 사용합니다.

저장소 루트에서 `ASSEMBLY`, `DEPLOY_ACCOUNT`, `DEPLOY_REGION`을 설정하고 합성본을
검사합니다.

```bash
python3 infra/scripts/check-assembly.py "$ASSEMBLY" \
  --account "$DEPLOY_ACCOUNT" --region "$DEPLOY_REGION"
```

이 명령은 manifest의 context 완결성, 템플릿의 계정·리전 및 AZ 형식을 검사합니다.
자동 배포는 명령이 성공한 동일 합성본을 `cdk deploy --app`에 전달합니다.

## Gateway 추적 전송

Gateway 추적 전송은 해당 계정·리전의 X-Ray trace destination이
`CloudWatchLogs / ACTIVE`일 때 동작합니다. 이 값은 계정·리전의 공유 설정입니다.

1. CatalogStorage 스택의 `TraceIngestionPolicy`를 구성합니다. 이 정책은 X-Ray 서비스에
   해당 계정·리전의 `aws/spans`와 `/aws/application-signals/data` 로그 수집 권한을 부여합니다.
2. 선택한 프로필·리전에서 destination을 조회합니다.

   ```bash
   aws xray get-trace-segment-destination \
     --profile "$AWS_PROFILE" --region "$DEPLOY_REGION"
   ```

3. 추적을 CloudWatch Logs로 전송할 환경에서는 destination을 설정합니다.

   ```bash
   aws xray update-trace-segment-destination --destination CloudWatchLogs \
     --profile "$AWS_PROFILE" --region "$DEPLOY_REGION"
   ```

4. 조회 결과가 `ACTIVE`가 되면 Gateway 스택을 배포합니다.

설정과 반영 상태는 [추적 전송 안내](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/omni-send-ai-agent-telemetry.html)를 참고하세요.

## Gateway와 도구 권한

Gateway는 기본 `ENFORCE` 모드와 REQUEST interceptor를 사용합니다. 빈 원장으로
처음 설치한 환경에서는 MCP를 먼저 등록할 수 있습니다. 도구 호출은 Agent 바인딩,
도구 승인 및 호출자의 권한을 구성한 뒤 사용합니다.

MCP 재배포는 코드 교체 전에 자산 버전 기대값을 초기화하고, 등록이 완료되면 새 버전을
기록합니다. 호출에 사용할 AgentToolBinding은 새 버전을 대상으로 구성합니다.

마지막 도구 회수·자산 삭제 시에는 해당 Gateway의 도메인 규칙과 바인딩 상태를 대조한 뒤
소유 정책을 정리합니다. 이 경로는 각 정책의 삭제 전후에 원장과 Gateway 강제 설정을 읽습니다.

## Agent Identity의 최초 생성

Agent Runtime을 생성하는 역할에는 다음 종속 작업의 권한이 필요합니다.

| 작업 | 리소스·설정 |
| --- | --- |
| OAuth 공급자의 관리형 secret 생성·읽기·갱신·삭제 | 해당 계정·리전의 `bedrock-agentcore-identity!default/oauth2/agora-agent-*` |
| Runtime Identity 서비스 연결 역할 생성 | `AWSServiceRoleForBedrockAgentCoreRuntimeIdentity`, `iam:AWSServiceName=runtime-identity.bedrock-agentcore.amazonaws.com` |
| 기본 token vault 생성 | `bedrock-agentcore:CreateTokenVault`, `token-vault/default` |
| Runtime endpoint 생성 | `bedrock-agentcore:CreateAgentRuntimeEndpoint`, 해당 계정·리전의 Runtime |
| Cognito client 조회·생성·읽기·삭제 | Gateway authorizer로 선택한 User Pool |
| workload identity 생성 | 기본 workload identity 디렉터리 및 애플리케이션의 `agora-agent-*` identity |
| Gateway 대상 정책 생성·갱신 | `ManageResourceScopedPolicy`와 해당 Gateway의 `InvokeGateway` |

Runtime은 자신의 ID를 이름으로 사용하는 workload identity를 생성합니다.
`InvokeGateway` 권한은 정책에 지정한 도구 동작을 확인할 때 사용합니다.

생성 실패 후 작업을 재개할 때는 Runtime·OAuth client·provider의 현재 상태와 job의
보상 기록을 먼저 조회합니다. 재개할 job은 현재 존재하는 리소스를 참조해야 합니다.
참조 예약의 정리는 관련 작업이 종료되고 외부 리소스 상태가 확인된 조건에서 수행합니다.

- [Runtime Identity 서비스 연결 역할](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-oauth.html)
- [Gateway 정책 권한](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/policy-permissions.html)

## 포털 주소와 브라우저 업로드

ECS Express 서비스 생성 후 HTTPS origin을 조회하고 다음 설정에 반영합니다.

- 웹/BFF: `AGORA_API_URL`, `AGORA_WEB_BASE_URL`
- Cognito: callback URL과 logout URL
- source S3: `AGORA_PORTAL_ORIGIN`을 CORS allowed origin으로 설정

각 값에는 브라우저에서 접속할 포털과 해당 API 서비스의 실제 origin을 사용합니다.
주소 설정이 완료된 서비스에서 로그인과 소스 업로드를 수행합니다.

포털 VPC는 인터넷 요청 수신과 태스크의 ECR 연결이 가능한 네트워크 설정을 사용합니다.
VPC Public Access Block을 적용하는 계정에서는 운영 정책에 맞는 포털 VPC 예외를
IaC로 관리합니다. 컨테이너 포트는 Express 로드밸런서 보안 그룹에서 접근하도록
구성하고, 데이터/API 요청에는 Cognito 인증을 적용합니다.

## AWS Agent Registry

SDK에 `AGORA_REGISTRY_NAMESPACE`에 해당하는 service model을 설치하고,
대상 계정의 `us-east-1` Registry를 사용합니다.

- [AWS Agent Registry 사용 안내](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry.html)

## 소스와 빌드 데이터 정리

소스 삭제는 해당 자산의 업로드·확정 작업을 종료한 상태에서 수행합니다. 객체의 버전과
delete marker를 대상으로 삭제를 요청하고, 개별 결과와 잔여 객체를 확인한 뒤 버전 인덱스를
정리합니다. Object Lock 보존 중인 객체는 보존 기간에 따라 유지됩니다.

job 출력, release 및 ECR은 각각의 참조 관계에 따라 정리합니다.
[빌드 운영 안내](build-operations.md)에 job별 보존·복구·정리 절차가 있습니다.
