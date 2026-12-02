"""Minimal, request-scoped registrant labels; never an authorization source."""
from __future__ import annotations


def registrant_labels(records, directory_factory):
    owners = {str(getattr(record, "owner_user", "") or "") for record in records}
    labels = {
        owner: {
            "owner_name": "",
            "owner_email": owner if "@" in owner else "",
            "owner_label_reason": "principal_not_found" if owner else "principal_not_recorded",
        }
        for owner in owners
    }
    # Legacy email identifiers remain email labels; do not infer a person's name.
    pending = {owner for owner in owners if owner and "@" not in owner}
    if not pending:
        return labels
    seen = set()
    page = None
    reason = "principal_not_found"
    try:
        directory = directory_factory()
        for _ in range(10):
            result = directory.list_users(query="", page=page, limit=60)
            for user in result.items:
                if user.sub in pending:
                    labels[user.sub] = {
                        "owner_name": user.name or "",
                        "owner_email": user.email or "",
                        "owner_label_reason": None,
                    }
                    pending.remove(user.sub)
            if not pending or result.next_page is None:
                break
            if result.next_page in seen:
                reason = "principal_directory_unobserved"
                break
            seen.add(result.next_page)
            page = result.next_page
        else:
            reason = "principal_directory_truncated"
    except Exception:
        # Display lookup failure must not prevent viewing the approval queue.
        reason = "principal_directory_unobserved"
    for owner in pending:
        labels[owner]["owner_label_reason"] = reason
    return labels
