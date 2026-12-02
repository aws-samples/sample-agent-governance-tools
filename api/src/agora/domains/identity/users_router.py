"""Admin-only Cognito user-management API."""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field

from ...shared.deps import get_user_management_service
from ...shared.message_codes import error_detail
from ..governance.authz import require_role
from .user_directory import UserDirectoryConflict, UserDirectoryNotFound
from .users_service import GrantRevocationError

router = APIRouter(
    prefix="/api/admin/identity/users",
    tags=["identity-users"],
    dependencies=[Depends(require_role("admin"))],
)


class UserItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    sub: str
    email: str
    name: str
    team: str
    groups: tuple[str, ...]
    status: str
    mfa_enabled: bool


class UserPage(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    items: tuple[UserItem, ...]
    next_page: str | None


class UserInvite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=3, max_length=320)
    name: str = Field(min_length=1, max_length=128)
    team: str = Field(default="", max_length=128)
    groups: tuple[str, ...] = Field(default=("user",), min_length=1, max_length=2)


class UserPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str | None = Field(default=None, min_length=3, max_length=320)
    name: str | None = Field(default=None, min_length=1, max_length=128)
    team: str | None = Field(default=None, max_length=128)
    groups: tuple[str, ...] | None = Field(default=None, min_length=1, max_length=2)


class BulkInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    csv: str = Field(min_length=1, max_length=1_000_000)


class BulkRowOutput(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    line: int
    email: str
    action: str
    errors: tuple[str, ...]


class BulkOutput(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    total: int
    passed: int
    failed: int
    rows: tuple[BulkRowOutput, ...]


def _service_call(callback, *, conflict_email: str | None = None):
    """서비스 호출을 감싸 사용자에게 보일 오류로 바꿔요.

    `conflict_email` 은 409 문장(`user.already_exists`)에 꽂히는 값이에요. 이 예외를 낼 수 있는
    경로는 초대(`create_user`)와 email 변경(`update_user`) 둘뿐이고, 두 경로 모두 요청 본문에
    email 이 있어서 호출부가 넘겨줘요. 넘어오지 않으면 예외 인자로 떨어지는데, 그건 어댑터가
    실은 Cognito `Username` 을 실어 보낼 수도 있는 값이라 폴백으로만 써요.
    """
    try:
        return callback()
    except UserDirectoryNotFound as exc:
        raise HTTPException(404, error_detail("user.not_found")) from exc
    except UserDirectoryConflict as exc:
        raise HTTPException(
            409,
            error_detail(
                "user.already_exists",
                params={"email": conflict_email or str(exc)},
            ),
        ) from exc
    except GrantRevocationError as exc:
        raise HTTPException(
            503,
            error_detail("user.disable_grant_revocation_failed"),
        ) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("", response_model=UserPage)
def list_users(
    q: str = Query(default="", max_length=128),
    group: str | None = Query(default=None),
    page: str | None = Query(default=None, max_length=4096),
):
    return _service_call(
        lambda: get_user_management_service().list_users(
            query=q,
            group=group,
            page=page,
        )
    )


@router.get("/{sub}", response_model=UserItem)
def get_user(sub: str):
    return _service_call(lambda: get_user_management_service().get(sub))


@router.post("", response_model=UserItem, status_code=status.HTTP_201_CREATED)
def invite_user(body: UserInvite):
    return _service_call(
        lambda: get_user_management_service().invite(
            email=body.email,
            name=body.name,
            team=body.team,
            groups=body.groups,
        ),
        conflict_email=body.email,
    )


@router.patch("/{sub}", response_model=UserItem)
def update_user(sub: str, body: UserPatch):
    if not body.model_fields_set:
        raise HTTPException(422, error_detail("common.field_required"))
    return _service_call(
        lambda: get_user_management_service().update(
            sub,
            email=body.email,
            name=body.name,
            team=body.team,
            groups=body.groups,
        ),
        conflict_email=body.email,
    )


@router.post("/{sub}/disable")
def disable_user(sub: str):
    revoked = _service_call(
        lambda: get_user_management_service().disable_and_revoke(
            sub,
            updated_at=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        )
    )
    return {"sub": sub, "disabled": True, "revoked_grants": revoked}


@router.post("/bulk:validate", response_model=BulkOutput)
def validate_bulk_users(body: BulkInput):
    return _service_call(
        lambda: get_user_management_service().bulk_validate(body.csv)
    )


@router.post("/bulk", response_model=BulkOutput)
def bulk_users(body: BulkInput):
    return _service_call(
        lambda: get_user_management_service().bulk_commit(body.csv)
    )
