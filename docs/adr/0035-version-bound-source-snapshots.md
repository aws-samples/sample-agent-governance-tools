# 버전이 고정된 소스 스냅샷

소스 저장소는 업로드 경로와 게시된 콘텐츠 경로를 분리합니다. 다운로드와 빌드는
게시 시 확정한 manifest와 파일별 S3 VersionId를 사용합니다.

## 업로드와 게시

클라이언트의 presigned PUT URL은 upload ID별 `_uploads/` 경로를 가리킵니다.
finalize는 파일을 읽고 길이와 SHA-256을 계산한 뒤 고유한 `_snapshots/` 경로에 저장합니다.
파일과 manifest 쓰기에 `IfNoneMatch="*"`를 적용하고 S3가 반환한 VersionId를 기록합니다.

DynamoDB의 게시 전이는 `STAGING` 상태, upload ID, 업로드 principal이 일치할 때 수행합니다.
각 finalizer는 별도의 snapshot 경로를 사용하며, 조건부 갱신에 성공한 경로가 게시 버전에 연결됩니다.
업로드 예약도 조건부 쓰기로 처리합니다.

## 다운로드와 빌드 입력

읽기와 다운로드 URL은 manifest의 파일별 VersionId를 참조합니다.
읽기 함수는 파일 길이와 SHA-256을 확인합니다. 배포 job에는 snapshot prefix,
manifest VersionId, manifest SHA-256을 저장합니다.

CodeBuild 검증기는 지정된 manifest와 파일 버전을 내려받아 검사합니다.
manifest에 없는 객체는 빌드 입력에 포함하지 않으며, 파일 누락이나 해시 불일치가 있으면
빌드를 중단합니다. 검증기는 `python -I`로 실행하여 업로드된 Python 파일과 import 경로를 분리합니다.

빌드를 요청하려면 게시된 snapshot 좌표와 manifest 정보가 필요합니다.
이 정보가 없는 소스는 파일을 업로드하고 finalize를 완료한 뒤 배포를 요청합니다.

## 소스 식별과 저장

Registry의 `sourcePrefix`는 물리 snapshot 경로를 보존합니다.
설치·게시·중복검토·삭제에서 사용하는 논리 asset/version은 공통 경로 파서로 해석합니다.

업로드 파일과 게시 snapshot은 별도 객체로 저장됩니다. 보존 정책을 변경하거나 객체를
정리할 때는 게시 manifest 및 배포 job이 참조하는 VersionId를 확인합니다.
빌드 역할의 소스 읽기 권한에는 `s3:GetObjectVersion`을 사용합니다.

관련 문서: [Job별 빌드 권한](0036-job-bound-builds.md),
[빌드 운영 안내](../build-operations.md),
[S3 조건부 쓰기](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html).
