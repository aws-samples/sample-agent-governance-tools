# Job별 빌드 권한

각 배포 job은 입력 소스, CodeBuild 프로젝트, 실행 역할, 산출물 위치를 빌드 기록에 저장합니다.
사용자 requirements 설치, MCP 모듈 import, Dockerfile 실행에는 해당 job의 실행 역할을 사용합니다.

## 실행 역할과 소스

API는 CodeBuild 제출 시 job별 `serviceRoleOverride`를 지정합니다.
역할 trust는 프로젝트 ARN과 계정을 지정하며, 역할 경로는 `/agora/build/<stage>/`입니다.
inline policy와 permissions boundary는 게시 source snapshot, job 출력 prefix,
이미지 저장소, 로그 그룹에 대한 권한을 정의합니다.
CodeBuild 프로젝트의 기본 역할에는 S3와 ECR 접근 거부를 설정합니다.

소스 사용 권한은 게시 버전의 게시자와 인증된 호출자가 일치하는지 확인하여 판정합니다.
빌드 입력에는 [소스 스냅샷](0035-version-bound-source-snapshots.md)의 prefix,
manifest VersionId, manifest SHA-256이 포함됩니다.

## 제출과 산출물

빌드 시작 전에 `BUILD#<job_id>` 항목을 조건부 생성합니다.
동일 job ID로 요청이 들어오면 저장된 입력과 상태를 확인하며, CodeBuild에 새 빌드를 제출하지 않습니다.
준비 또는 제출 결과를 확인할 수 없으면 `BUILD_READBACK_REQUIRED`로 처리합니다.

완료된 빌드는 기록에 저장한 역할·프로젝트·입력 환경·출력 위치와 대조합니다.
zip은 출력 객체의 정확한 VersionId를 읽어 해시를 검사하고, 빌드 역할에 쓰기 권한이 없는
`releases/` 경로로 복사합니다. 배포에는 복사본 VersionId를 전달합니다.
컨테이너는 job별 immutable tag에서 확인한 digest URI를 사용합니다.

## 보존과 정리

빌드 종료가 확인되면 ARN과 BuildId 태그가 일치하는 임시 역할을 회수합니다.
임시 `_build/` 출력의 기본 보존 기간은 7일, job 로그는 30일입니다.
최종 release, 이미지, 빌드 기록은 운영자가 참조 관계를 확인하여 정리합니다.

실행 확인과 역할 회수 절차는 [빌드 운영 안내](../build-operations.md)를 따릅니다.
