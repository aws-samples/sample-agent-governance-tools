"""Registry metadata for inventory; no security verdicts or usage aggregation."""
from ...shared.deps import get_cognito_user_directory, get_registry, get_registry_id
from .owner_labels import registrant_labels
from .queue_router import asset_view

def _queue_annotations():
    records = get_registry().list_records(get_registry_id(), max_results=1000)
    labels = registrant_labels(records, get_cognito_user_directory)
    rows = []
    for rec in records:
        row = asset_view(rec)
        row.update(labels[str(getattr(rec, "owner_user", "") or "")])
        descriptors = getattr(rec, "descriptors", {}) or {}
        agent = descriptors.get("agent", {})
        row.update(asset_type=row["descriptor_type"], descriptors=descriptors,
                   model=agent.get("model", "") if isinstance(agent, dict) else "")
        rows.append(row)
    return rows
