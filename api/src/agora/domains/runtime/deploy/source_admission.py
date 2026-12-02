"""Admit deployment source from its durable publisher, before reading code."""


class SourceAdmissionDenied(PermissionError):
    pass


def require_source_owner(store, asset_id: str, version: str, principal: str):
    record = next(
        (item for item in store.list_versions(asset_id) if item.version == version),
        None,
    )
    if record is None:
        raise SourceAdmissionDenied("Source version is unavailable.")
    if not principal or not record.published_by or record.published_by != principal:
        raise SourceAdmissionDenied("Only the source publisher may deploy this version.")
    return record
