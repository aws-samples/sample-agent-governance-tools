"""Read-only presentation of the authorization request ledger snapshot."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Literal
from unicodedata import normalize

from .models import AgentToolBinding, ApprovalState, DesiredState

RequestSortKey = Literal[
    "agentName", "assetName", "operationId", "requestJustification",
    "requestedByName", "requestedByEmail", "requestedAt", "approvedAt", "progress",
]
RequestSortDirection = Literal["asc", "desc"]
RequestLocale = Literal["ko", "en"]


def is_requested_authorization(binding: AgentToolBinding) -> bool:
    """The pending approval subset shared by the list and home summary."""
    return (
        binding.desired_state is DesiredState.ALLOWED
        and binding.approval_state is ApprovalState.REQUESTED
    )


def search_text(value: str) -> str:
    return normalize("NFC", value).casefold().strip()


def stored_timestamp(value: str) -> datetime | None:
    """A timestamp without a timezone is unobserved, not a local-time guess."""
    try:
        parsed = datetime.fromisoformat(value)
    except (ValueError, TypeError):
        return None
    return parsed if parsed.tzinfo is not None else None


def _kst_midnight(value: str) -> datetime | None:
    if not value:
        return None
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("Requested dates must use YYYY-MM-DD")
    return datetime.fromisoformat(value).replace(tzinfo=timezone(timedelta(hours=9)))


@dataclass(frozen=True)
class RequestFilters:
    agent_name: str
    requester: str
    start: datetime | None
    end: datetime | None

    @classmethod
    def parse(
        cls, agent_name: str, requester: str, requested_from: str, requested_to: str
    ) -> RequestFilters:
        start, end = _kst_midnight(requested_from), _kst_midnight(requested_to)
        if start is not None and end is not None and start > end:
            raise ValueError("requested_from must not be after requested_to")
        try:
            end = end + timedelta(days=1) if end is not None else None
        except OverflowError as exc:
            raise ValueError("requested_to must allow an exclusive next-day boundary") from exc
        return cls(search_text(agent_name), search_text(requester), start, end)

    def matches_date(self, value: str) -> bool:
        if self.start is None and self.end is None:
            return True
        timestamp = stored_timestamp(value)
        return (
            timestamp is not None
            and (self.start is None or timestamp >= self.start)
            and (self.end is None or timestamp < self.end)
        )

    def matches_names(self, agent_name: str, *requester_values: str) -> bool:
        return (
            self.agent_name in search_text(agent_name)
            and (
                not self.requester
                or any(self.requester in search_text(value) for value in requester_values)
            )
        )


def _sort_value(
    row: dict, key: RequestSortKey, locale: RequestLocale
) -> str | int | datetime | None:
    if key in ("requestedAt", "approvedAt"):
        return stored_timestamp(row[key])
    if key == "progress":
        return sum(step["state"] == "SATISFIED" for step in row["steps"])
    if key == "agentName":
        return search_text(row["agentName"] or row["agentId"])
    if key == "requestedByName":
        names = (row["requestedByName"], row["requestedByNameEn"])
        if locale == "en":
            names = names[::-1]
        return search_text(names[0] or names[1])
    return search_text(row[key])


def _sort_by(
    rows: list[dict], key: RequestSortKey, direction: RequestSortDirection, locale: RequestLocale
) -> list[dict]:
    # Partition missing observations before reversing so they stay last in both directions.
    values = [(_sort_value(row, key, locale), row) for row in rows]
    known = [(value, row) for value, row in values if value is not None and value != ""]
    unknown = [row for value, row in values if value is None or value == ""]
    known.sort(key=lambda pair: pair[0], reverse=direction == "desc")
    return [row for _, row in known] + unknown


def page_requests(
    rows: list[dict], *, page: int, page_size: int,
    sort_by: RequestSortKey = "requestedAt",
    sort_dir: RequestSortDirection = "desc",
    locale: RequestLocale = "ko",
) -> tuple[list[dict], dict]:
    # Stable sorts: identity is the final tie-break, never the snapshot's scan order.
    ordered = sorted(rows, key=lambda row: (
        row["agentId"], row["assetId"], row["assetVersion"], row["operationId"]
    ))
    ordered = _sort_by(ordered, "agentName", "asc", locale)
    ordered = _sort_by(ordered, "requestedAt", "desc", locale)
    if sort_by != "requestedAt" or sort_dir != "desc":
        ordered = _sort_by(ordered, sort_by, sort_dir, locale)
    total = len(ordered)
    total_pages = (total + page_size - 1) // page_size
    start = (page - 1) * page_size
    return ordered[start:start + page_size], {
        "page": page,
        "page_size": page_size,
        "total_items": total,
        "total_pages": total_pages,
        "has_next": page < total_pages,
        "has_previous": page > 1 and total_pages > 0,
    }
