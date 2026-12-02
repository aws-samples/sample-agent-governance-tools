"""Authenticated, bounded email/name lookup for selecting an asset owner."""
from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel

from ...shared.deps import get_user_management_service
from ..governance.authz import require_role
from .user_directory import UserDirectoryNotFound

router = APIRouter(
    prefix="/api/directory",
    tags=["identity-directory"],
    # 등록 폼에서 쓰니 일반 사용자도 호출할 수 있어야 해요. 익명은 안 돼요.
    dependencies=[Depends(require_role("user", "admin"))],
)

_log = logging.getLogger(__name__)

_MIN_QUERY = 2
_MAX_ITEMS = 10


class DirectoryMember(BaseModel):
    """담당자 지정에 필요한 최소 정보. 인가 주체 식별자(`sub`)는 싣지 않아요."""

    email: str
    name: str


class DirectoryPage(BaseModel):
    items: tuple[DirectoryMember, ...]
    # 상한(10건)에 걸려 잘렸는지. True 면 화면이 "검색어를 더 좁혀 주세요"를 보여줘요 —
    # 잘린 목록을 전체처럼 보여주면 사용자가 없는 사람이라고 오해해요.
    truncated: bool


@router.get("/members", response_model=DirectoryPage)
def search_members(request: Request, q: str = Query(default="", max_length=128)):
    """이름·email 로 회원을 검색해요. 담당자 지정 전용 최소 투영이에요."""
    query = q.strip()
    if len(query) < _MIN_QUERY:
        raise HTTPException(
            422,
            f"검색어를 {_MIN_QUERY}자 이상 입력해 주세요 — 전체 목록은 내려주지 않아요.",
        )

    svc = get_user_management_service()
    fetch_limit = _MAX_ITEMS + 1

    try:
        email_page = svc.list_contact_candidates(
            query=query, limit=fetch_limit, attribute="email",
        )
        name_page = svc.list_contact_candidates(
            query=query, limit=fetch_limit, attribute="name",
        )
    except UserDirectoryNotFound:
        return DirectoryPage(items=(), truncated=False)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc

    # email 기준 dedup 합집합 (email·name 양쪽에서 매칭되어도 1건)
    seen_emails: dict[str, DirectoryMember] = {}
    for item in (*email_page.items, *name_page.items):
        email = (getattr(item, "email", "") or "").strip()
        if not email:
            # email 이 없는 계정은 담당자로 지정할 수 없어요.
            continue
        key = email.lower()
        if key not in seen_emails:
            seen_emails[key] = DirectoryMember(
                email=email, name=getattr(item, "name", "") or ""
            )

    # truncated 판정: 제외 이전 합집합 크기 + 어느 축이든 next_page 있으면 True
    union_size = len(seen_emails)
    truncated = not (
        email_page.next_page is None
        and name_page.next_page is None
        and union_size <= _MAX_ITEMS
    )

    members = sorted(seen_emails.values(), key=lambda m: m.email.casefold())

    return DirectoryPage(items=tuple(members[:_MAX_ITEMS]), truncated=truncated)
