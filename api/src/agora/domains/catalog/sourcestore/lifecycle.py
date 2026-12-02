"""Durable writer membership and purge intent for versioned source assets."""
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import time
from uuid import uuid4

from botocore.exceptions import ClientError

from .models import SourceStoreError


class SourceLifecycleBusy(SourceStoreError):
    """A purge or unresolved source writer requires readback."""


class SourceUploadQuotaExceeded(SourceStoreError):
    """The authenticated publisher's current upload window is exhausted."""


MAX_UPLOAD_TICKETS_PER_HOUR = 20
MAX_UPLOAD_BYTES_PER_HOUR = 512 * 1024 * 1024
MAX_SOURCE_WRITERS = 32


@dataclass
class PurgeLease:
    token: str
    upload_expires_at: int
    completed: bool = False


class DynamoSourceLifecycle:
    def __init__(self, table, *, upload_ttl: int = 3600, now=None):
        self._table = table
        self._upload_ttl = upload_ttl
        self._now = now or time.time

    @staticmethod
    def _key(asset_id):
        return {"PK": f"ASSET#{asset_id}", "SK": "LIFECYCLE"}

    def reserve_upload(self, principal: str, size: int) -> None:
        """One fixed row per principal, with conditional rollover and no ambiguous retry."""
        if not isinstance(principal, str) or not principal.strip():
            raise ValueError("An authenticated source publisher is required.")
        if not isinstance(size, int) or isinstance(size, bool) or size < 0:
            raise ValueError("Upload bytes must be a non-negative integer.")
        principal = principal.strip()
        key = {"PK": "UPLOAD_QUOTA#" + hashlib.sha256(principal.encode()).hexdigest(), "SK": "HOUR"}
        for _ in range(3):
            window = int(self._now()) // 3600
            current = self._table.get_item(Key=key, ConsistentRead=True).get("Item")
            if current is None:
                count, total = 1, size
            else:
                old_window = int(current["window"])
                if old_window > window:
                    raise SourceLifecycleBusy("Upload quota clock requires readback.")
                count = int(current["tickets"]) + 1 if old_window == window else 1
                total = int(current["bytes"]) + size if old_window == window else size
            if count > MAX_UPLOAD_TICKETS_PER_HOUR or total > MAX_UPLOAD_BYTES_PER_HOUR:
                raise SourceUploadQuotaExceeded(
                    "Upload quota reached (20 tickets or 512 MiB per hour); retry in the next UTC hour."
                )
            names = {"#w": "window", "#n": "tickets", "#b": "bytes"}
            values = {":window": window, ":count": count, ":bytes": total}
            condition = "attribute_not_exists(PK)"
            if current is not None:
                condition = "#w = :old_window AND #n = :old_count AND #b = :old_bytes"
                values.update({
                    ":old_window": current["window"], ":old_count": current["tickets"],
                    ":old_bytes": current["bytes"],
                })
            try:
                self._table.update_item(
                    Key=key, UpdateExpression="SET #w = :window, #n = :count, #b = :bytes",
                    ConditionExpression=condition, ExpressionAttributeNames=names,
                    ExpressionAttributeValues=values,
                )
                return
            except ClientError as exc:
                if exc.response["Error"]["Code"] != "ConditionalCheckFailedException":
                    raise
        raise SourceLifecycleBusy("Upload quota changed concurrently; retry the request.")

    def acquire_writer(self, asset_id: str, operation: str = "source") -> str:
        token = f"{operation}:{uuid4().hex}"
        try:
            self._table.update_item(
                Key=self._key(asset_id),
                UpdateExpression=(
                    "SET #s = if_not_exists(#s, :active), "
                    "upload_expires_at = if_not_exists(upload_expires_at, :expiry) "
                    "ADD writer_tokens :tokens"
                ),
                ConditionExpression=(
                    "(attribute_not_exists(#s) OR #s = :active) "
                    "AND attribute_not_exists(purge_token) "
                    "AND (attribute_not_exists(writer_tokens) OR size(writer_tokens) < :max_writers)"
                ),
                ExpressionAttributeNames={"#s": "state"},
                ExpressionAttributeValues={
                    ":active": "ACTIVE", ":tokens": {token},
                    ":expiry": int(self._now()) + self._upload_ttl,
                    ":max_writers": MAX_SOURCE_WRITERS,
                },
            )
        except ClientError as exc:
            if exc.response["Error"]["Code"] == "ConditionalCheckFailedException":
                raise SourceLifecycleBusy(
                    "Source is busy or deletion is pending; active operations require readback."
                ) from exc
            raise
        return token

    def release_writer(self, asset_id: str, token: str) -> None:
        try:
            self._table.update_item(
                Key=self._key(asset_id),
                UpdateExpression="DELETE writer_tokens :tokens",
                ConditionExpression="contains(writer_tokens, :token)",
                ExpressionAttributeValues={":tokens": {token}, ":token": token},
            )
        except ClientError as exc:
            if exc.response["Error"]["Code"] == "ConditionalCheckFailedException":
                raise SourceLifecycleBusy("Source writer ownership could not be confirmed.") from exc
            raise

    def note_upload_urls(self, asset_id: str, token: str) -> None:
        """Advance expiry after URL generation; never shorten another ticket's lifetime."""
        expiry = int(self._now()) + self._upload_ttl
        try:
            self._table.update_item(
                Key=self._key(asset_id),
                UpdateExpression="SET upload_expires_at = :expiry",
                ConditionExpression=(
                    "contains(writer_tokens, :token) AND "
                    "(attribute_not_exists(upload_expires_at) OR upload_expires_at < :expiry)"
                ),
                ExpressionAttributeValues={":expiry": expiry, ":token": token},
            )
        except ClientError as exc:
            if exc.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise
            item = self._table.get_item(Key=self._key(asset_id), ConsistentRead=True).get("Item", {})
            if token not in item.get("writer_tokens", ()) or int(item.get("upload_expires_at", 0)) < expiry:
                raise SourceLifecycleBusy("Upload capability expiry could not be recorded.") from exc

    @contextmanager
    def writer(self, asset_id: str, operation: str):
        token = self.acquire_writer(asset_id, operation)
        settled = False
        try:
            yield token
            settled = True
        except (SourceStoreError, ValueError):
            # These are explicit local validation/CAS outcomes, not ambiguous SDK calls.
            settled = True
            raise
        finally:
            # Time alone never clears an interrupted/uncertain writer.
            if settled:
                self.release_writer(asset_id, token)

    @contextmanager
    def purge(self, asset_id: str):
        token = uuid4().hex
        try:
            result = self._table.update_item(
                Key=self._key(asset_id),
                UpdateExpression=(
                    "SET #s = :purging, purge_token = :token, "
                    "upload_expires_at = if_not_exists(upload_expires_at, :expiry)"
                ),
                ConditionExpression=(
                    "attribute_not_exists(writer_tokens) AND attribute_not_exists(purge_token)"
                ),
                ExpressionAttributeNames={"#s": "state"},
                ExpressionAttributeValues={
                    ":purging": "PURGING", ":token": token,
                    # First contact with a preexisting asset must cover already issued URLs.
                    ":expiry": int(self._now()) + self._upload_ttl,
                },
                ReturnValues="ALL_NEW",
            )
        except ClientError as exc:
            if exc.response["Error"]["Code"] == "ConditionalCheckFailedException":
                raise SourceLifecycleBusy(
                    "Source writers or another purge are active; readback is required."
                ) from exc
            raise
        lease = PurgeLease(token, int(result["Attributes"]["upload_expires_at"]))
        settled = False
        try:
            yield lease
            settled = True
        finally:
            if settled:
                self._table.update_item(
                    Key=self._key(asset_id),
                    UpdateExpression="SET #s = :state REMOVE purge_token",
                    ConditionExpression="purge_token = :token",
                    ExpressionAttributeNames={"#s": "state"},
                    ExpressionAttributeValues={
                        ":state": "ACTIVE" if lease.completed else "PURGING", ":token": token,
                    },
                )

    def remaining_upload_seconds(self, lease: PurgeLease) -> int:
        return max(0, lease.upload_expires_at - int(self._now()))
