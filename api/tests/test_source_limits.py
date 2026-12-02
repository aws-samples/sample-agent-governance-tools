"""Upload budgets apply before allocating cloud resources or reading bodies."""
from unittest.mock import Mock

import pytest

from agora.domains.catalog.sourcestore.models import FileSpec
from agora.shared.source_snapshot import read_verified
import test_source_snapshot as fixtures


@pytest.mark.parametrize("size", [16 * 1024 * 1024 + 1, True, 1.5])
def test_invalid_or_excessive_file_size_is_rejected(size):
    with pytest.raises(ValueError):
        FileSpec("main.py", size)


def test_file_count_and_aggregate_size_reject_before_storage():
    for files in (
        [FileSpec(f"f{n}.py", 1) for n in range(501)],
        [FileSpec(f"f{n}.py", 16 * 1024 * 1024) for n in range(5)],
    ):
        case = fixtures.SnapshotTests()
        case.setUp()
        with pytest.raises(ValueError):
            case.store.presign_upload("owner/example", "mcp", "1.0.0", files, principal="owner")
        assert case.table.item is None
        assert case.s3.urls == []


def test_presigned_upload_is_bound_to_declared_content_length():
    case = fixtures.SnapshotTests()
    case.setUp()
    case.stage(b"data")
    assert case.s3.urls[0][1]["ContentLength"] == 4


def test_oversized_stored_declaration_cannot_trigger_a_large_read():
    case = fixtures.SnapshotTests()
    case.setUp()
    ticket, _ = case.stage()
    case.table.item["declared"]["main.py"] = 16 * 1024 * 1024 + 1
    case.s3.get_object = Mock()
    with pytest.raises(ValueError):
        case.finalize(ticket)
    case.s3.get_object.assert_not_called()


def test_published_oversized_entry_is_rejected_before_s3_read():
    s3 = Mock()
    with pytest.raises(ValueError):
        read_verified(s3, bucket="fixture", key="main.py", entry={
            "version_id": "v1", "size": 16 * 1024 * 1024 + 1, "sha256": "a" * 64,
        })
    s3.get_object.assert_not_called()
