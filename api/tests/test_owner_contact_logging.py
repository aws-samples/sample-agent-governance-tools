"""Owner-contact validation logs must not copy identity data into telemetry."""
import logging

import pytest

from agora.domains.catalog.router import _require_responsibility_contacts


@pytest.mark.parametrize("contact,expected_reason", [
    ("", "owner_contact_required"),
    ("Private Person <private.owner@example.invalid>", "owner_contact_invalid"),
    ("private.owner@example.invalid\nsecond line", "owner_contact_invalid"),
])
def test_incomplete_owner_warning_contains_only_nonidentifying_metadata(
    caplog, contact, expected_reason,
):
    with caplog.at_level(logging.WARNING, logger="agora.domains.catalog.router"):
        _require_responsibility_contacts(contact, trigger="publish")

    assert len(caplog.records) == 1
    record = caplog.records[0]
    # Test raw LogRecord data as structured handlers serialize extra fields even
    # when the default console formatter does not display them.
    emitted = repr(record.__dict__) + record.getMessage() + caplog.text
    assert "private.owner@example.invalid" not in emitted
    if contact:
        assert contact not in emitted
    assert "owner_contact" not in record.__dict__
    assert record.args == ()
    assert record.exc_info is None
    assert record.trigger == "publish"
    assert record.blocking_reasons == (expected_reason,)


def test_valid_owner_contact_emits_no_warning(caplog):
    with caplog.at_level(logging.WARNING, logger="agora.domains.catalog.router"):
        _require_responsibility_contacts("private.owner@example.invalid", trigger="publish")
    assert caplog.records == []
