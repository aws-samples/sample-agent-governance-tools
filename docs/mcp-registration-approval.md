# MCP와 Initializr Agent 등록 승인

관리자는 `/admin/settings`에서 MCP와 Initializr Agent의 등록 승인 방식을 설정합니다.
각 설정은 요청에 포함된 필드만 갱신합니다.

## 사용자 이메일

사람용 Cognito 풀은 이메일 변경 요청 시 새 주소의 검증이 완료될 때까지 저장된 이메일을
유지합니다. CDK의 `keepOriginal: { email: true }`가
`UserAttributeUpdateSettings.AttributesRequireVerificationBeforeUpdate`를 `["email"]`로 설정합니다.
검증을 마친 이메일 변경은 허용하며, 자체 회원가입은 비활성화합니다.
관리자는 계정을 생성할 때 이메일 정보와 검증 상태를 확인합니다.

## 등록 승인 설정

| 설정 | 기본값 | 자동 승인 대상 |
|---|---|---|
| MCP · 도구 등록 자동 승인 | OFF | 새 외부 MCP 연결 또는 새 MCP 배포 등록 |
| Initializr 생성 Agent 자동 승인 | ON | 생성 원본과 배포 검증 결과가 확인된 새 Initializr Agent |

## 등록 판정

자동 승인 대상은 담당자 연락처 확인을 거쳐 Registry 승인 상태로 전환됩니다.
대기 중인 자산의 판정은 승인 큐에서 처리합니다.

Initializr Agent는 인증된 생성자의 생성 기록과 게시 소스가 일치해야 합니다.
서버는 생성 시 기록한 파일 해시와 불변 업로드 manifest를 비교하고, 배포 job의 소유자,
소스 버전, 완료 상태와 검증 결과를 확인합니다.
`deployment_source=initializr` 값은 이 확인에 사용하는 조건 중 하나입니다.
수정된 소스, 생성 기록을 확인할 수 없는 소스, 재배포는 수동 검토로 처리합니다.
Initializr 자동 승인을 끄면 새 Initializr Agent도 승인 대기로 등록됩니다.

등록 승인은 자산 심사 상태를 결정합니다. Agent의 도구 사용 승인과 호출자의 도구 권한은
각각 별도로 설정합니다. Agent에 도구를 추가하려면 구성에 포함하여 재배포합니다.
도구 승인 후 Gateway 정책 적용이 진행 중이면 화면에 진행 상태를 표시합니다.
승인 버튼으로 처리를 재개하면 저장된 승인·감사 기록을 유지하면서 정책을 적용합니다.

## 승인 결과와 재시도

승인 큐의 수동 승인·반려와 자동 등록 판정은 레코드별 잠금을 사용합니다.
해당 경로는 상태를 읽고 감사 의도를 저장한 뒤 Registry를 변경하며,
결과를 확인한 후 잠금을 해제합니다.

| 응답 | 처리 절차 |
|---|---|
| `409 registry_decision_in_progress` | 처리 중인 요청의 완료 상태를 확인합니다. |
| `502 registry_decision_unconfirmed` | Registry 최종 상태를 확인한 뒤 같은 요청을 재시도합니다. |

명시적 재시도에서 저장된 목표 상태가 확인되면 Registry 변경이나 감사 기록 추가 없이
요청을 완료합니다. 목표 상태를 확인할 수 없으면 잠금을 유지합니다.
자동 승인 시도는 레코드별로 한 번 예약하며, 후속 처리는 Registry 상태 확인과 수동 검토로 진행합니다.

## 프로세스 중단 시 처리

DynamoDB 잠금은 `PK=GOV#DECISIONCLAIM`, `SK=REC#{record_id}`에 저장하며 자동 만료하지 않습니다.
여러 프로세스로 운영할 때는 DynamoDB 저장소를 사용합니다.

`in_progress`가 남아 있으면 점유한 작업과 AWS 호출이 종료됐는지 확인하고,
감사 의도와 Registry 최종 상태를 대조합니다. 잠금을 조정할 때는 확인한 점유 토큰과
일치하는 항목만 조건부로 변경합니다. 승인 큐 API의 재시도는 `unconfirmed` 상태를 복구합니다.
