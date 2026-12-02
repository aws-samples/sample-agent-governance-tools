"""DynamoGovStore — GovStore와 동일 시그니처의 DynamoDB 백엔드(멀티인스턴스 공유).

단일 테이블 PK/SK:
  GOV#TIER / TIER#{tier}          등급 셀 매트릭스
  GOV#SETTINGS / SETTINGS         콘솔 설정
  GOV#TARGETTIER / REC#{id}       자산별 목표 등급
  GOV#APPROVALBLOCK / REC#{id}    자동승인 차단 사유(자산별 최신 1건)
  SCAN#{id} / TS#{ts}             스캔 결과(append; scan_id 있으면 그걸 SK로 멱등)
  OVERLAP#{id} / TS#{ts}          중복검토 결과(append)
  DECISION#{id} / TS#{ts}         판정 이력(append-only)

인메모리 캐시가 없어요 — 매 호출 조회라 프로세스 간 상태가 항상 일치해요(캐시 불일치 제거).
"""
from __future__ import annotations

from dataclasses import asdict, fields
from threading import local

from boto3.dynamodb.conditions import Key
from botocore.exceptions import ClientError

from .models import (
    ApprovalBlockRecord,
    AUTO_APPROVAL_SETTINGS,
    ConsoleSettings,
    DecisionRecord,
    OverlapRecord,
)

DEFAULT_TIER = "minimal"
_SETTINGS_FIELDS = {f.name for f in fields(ConsoleSettings)}
_APPROVAL_BLOCK_FIELDS = {f.name for f in fields(ApprovalBlockRecord)}


class DynamoGovStore:
    def __init__(self, *, table_name, region, client=None) -> None:
        self._table_name = table_name
        self._region = region
        self._table = client
        self._thread_local = local()

    def _tbl(self):
        if self._table is not None:
            return self._table
        table = getattr(self._thread_local, "table", None)
        if table is None:
            import boto3
            from ...shared.aws_request_budget import decision_client_config
            # boto3 resource/Table은 thread-safe가 아니므로 요청 enrich worker마다
            # 독립 인스턴스를 유지해요. 저수준 client와 달리 resource를 공유하면 안 돼요.
            table = boto3.resource(
                "dynamodb", region_name=self._region,
                config=decision_client_config(),
            ).Table(self._table_name)
            self._thread_local.table = table
        return table

    def _put(self, pk: str, sk: str, payload: dict) -> None:
        item = {"PK": pk, "SK": sk, **payload}
        self._tbl().put_item(Item={k: v for k, v in item.items() if v is not None})

    def remember_initializr_source(self, principal: str, digest: str) -> None:
        self._put(f"INITIALIZR#{principal}", f"SOURCE#{digest}", {"generated": True})

    def has_initializr_source(self, principal: str, digest: str) -> bool:
        response = self._tbl().get_item(
            Key={"PK": f"INITIALIZR#{principal}", "SK": f"SOURCE#{digest}"},
            ConsistentRead=True,
        )
        return response.get("Item", {}).get("generated") is True

    def _query(self, pk: str) -> list[dict]:
        """파티션 전체를 읽어요 — `LastEvaluatedKey` 를 끝까지 따라가요.

        ⚠️ 첫 페이지만 읽으면 **조용히 틀린 답**이 나와요. 같은 클래스의
        `_latest_scan_by_record` 가 그 이유를 이미 적어 뒀는데(「scan 은 페이지당 1MB라 첫
        페이지만 읽으면 뒷페이지 레코드를 조용히 놓쳐요」) 이 헬퍼는 안 고쳐져 있었어요
        (2026-09-06, PR #218 적대적 리뷰가 잡았어요). `latest_scan` 이 이걸 써서 그 파티션의
        `data.ts` 최댓값을 고르므로, `SCAN#<record>` 가 1MB 를 넘으면 **뒷페이지의 더 최신
        `failed`·`running` 을 못 보고 첫 페이지의 옛 `done` 을 최신으로 답해요.** 그 값이
        고객·감사용 위협리포트의 위험도·findings·스캔 상태로 나가고, `ReportService` 의 캐시
        서명(`scan_ts`)까지 그 값이라 캐시가 새 스캔으로 갱신되지 않아요.

        페이지를 더 읽는 것은 어떤 호출자도 깨지 않아요 — 5개 호출자 전부 결과를 필터·정렬해서
        쓰고, 「항목이 더 많으면 안 되는」 곳이 없어요.
        """
        items: list[dict] = []
        kwargs: dict = {"KeyConditionExpression": Key("PK").eq(pk)}
        while True:
            resp = self._tbl().query(**kwargs)
            items.extend(resp.get("Items", []))
            token = resp.get("LastEvaluatedKey")
            if not token:
                return items
            kwargs["ExclusiveStartKey"] = token

    # --- tiers ---


    # --- settings ---
    def get_settings(self) -> ConsoleSettings:
        # Registration approval policy must observe a completed admin disable immediately.
        resp = self._tbl().get_item(
            Key={"PK": "GOV#SETTINGS", "SK": "SETTINGS"}, ConsistentRead=True)
        raw = (resp.get("Item") or {}).get("data", {})
        s = ConsoleSettings(**{k: v for k, v in raw.items() if k in _SETTINGS_FIELDS})
        return s

    def put_settings(self, settings: ConsoleSettings) -> None:
        self._put("GOV#SETTINGS", "SETTINGS", {"data": asdict(settings)})

    def patch_settings(self, changes: dict) -> ConsoleSettings:
        """Atomically update supplied fields; never rewrite a stale policy snapshot."""
        if not changes or changes.keys() - _SETTINGS_FIELDS:
            raise ValueError("A patch requires known settings fields")
        table = self._tbl()
        key = {"PK": "GOV#SETTINGS", "SK": "SETTINGS"}
        # DynamoDB cannot update children of a missing map. Initialization is
        # conditional within the expression and cannot overwrite another writer.
        table.update_item(
            Key=key, UpdateExpression="SET #data = if_not_exists(#data, :empty)",
            ExpressionAttributeNames={"#data": "data"},
            ExpressionAttributeValues={":empty": {}},
        )
        names = {"#data": "data"}
        values = {}
        assignments = []
        for index, (field_name, value) in enumerate(changes.items()):
            name, token = f"#f{index}", f":v{index}"
            names[name] = field_name
            values[token] = value
            assignments.append(f"#data.{name} = {token}")
        response = table.update_item(
            Key=key, UpdateExpression="SET " + ", ".join(assignments),
            ExpressionAttributeNames=names, ExpressionAttributeValues=values,
            ReturnValues="ALL_NEW",
        )
        raw = response["Attributes"]["data"]
        return ConsoleSettings(**{k: v for k, v in raw.items() if k in _SETTINGS_FIELDS})

    # --- categories ---
    def get_categories(self) -> list[str]:
        response = self._tbl().get_item(
            Key={"PK": "GOV#CATEGORY", "SK": "LIST"},
        )
        raw = (response.get("Item") or {}).get("items", [])
        return [str(item) for item in raw]

    def put_categories(self, items: list[str]) -> None:
        from .store import normalize_categories

        self._put(
            "GOV#CATEGORY",
            "LIST",
            {"items": normalize_categories(items)},
        )

    # --- scans ---







    # --- overlaps ---
    def add_overlap(self, record_id: str, overlap: OverlapRecord) -> None:
        self._put(f"OVERLAP#{record_id}", f"TS#{overlap.ts}", {"data": asdict(overlap)})

    def latest_overlap(self, record_id: str) -> OverlapRecord | None:
        items = self._query(f"OVERLAP#{record_id}")
        if not items:
            return None
        items.sort(key=lambda it: it.get("data", {}).get("ts", it["SK"]))
        return OverlapRecord(**items[-1]["data"])

    def all_overlaps(self) -> dict[str, OverlapRecord]:
        """record_id → 최신 OverlapRecord. 단일 scan + PK prefix 필터(all_decisions와 같은 패턴).

        자산마다 query하면 N+1이라 인벤토리 화면이 자산 수만큼 왕복해요. `running_record_ids`가
        하는 "PK별 최신 하나 고르기"와 같은 방식으로 한 번에 모아요.
        """
        latest: dict[str, dict] = {}
        for it in self._tbl().scan().get("Items", []):
            pk = it.get("PK", "")
            if not pk.startswith("OVERLAP#"):
                continue
            record_id = pk[len("OVERLAP#"):]
            data = it.get("data", {})
            prev = latest.get(record_id)
            if prev is None or data.get("ts", "") > prev.get("ts", ""):
                latest[record_id] = data
        return {rid: OverlapRecord(**data) for rid, data in latest.items()}

    # --- decisions ---
    def add_decision(self, record_id: str, decision: DecisionRecord) -> None:
        self._put(f"DECISION#{record_id}", f"TS#{decision.ts}", {"data": asdict(decision)})

    def reserve_auto_approval(
        self, record_id: str, decision: DecisionRecord, *, approval_setting: str | None = None,
    ) -> bool:
        """One durable, audited attempt per Registry record across workers."""
        if approval_setting is not None:
            return self._reserve_configured_approval(record_id, decision, approval_setting)
        try:
            self._tbl().put_item(
                Item={"PK": f"DECISION#{record_id}", "SK": "AUTO_REGISTRATION",
                      "data": asdict(decision)},
                ConditionExpression="attribute_not_exists(PK)",
            )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return False
            raise
        return True

    def _reserve_configured_approval(self, record_id, decision, approval_setting):
        """Linearize the policy check and approval intent against administrator changes."""
        if approval_setting not in AUTO_APPROVAL_SETTINGS:
            raise ValueError("Invalid automatic approval setting")
        import boto3
        from boto3.dynamodb.types import TypeSerializer
        from ...shared.aws_request_budget import decision_client_config

        serializer = TypeSerializer()
        def values(value):
            return {key: serializer.serialize(item) for key, item in value.items()}
        condition = "#data.#setting = :enabled"
        if getattr(ConsoleSettings(), approval_setting) is True:
            condition = "attribute_not_exists(#data.#setting) OR " + condition
        try:
            client = getattr(self._thread_local, "transaction_client", None)
            if client is None:
                client = boto3.client("dynamodb", region_name=self._region, config=decision_client_config())
                self._thread_local.transaction_client = client
            client.transact_write_items(TransactItems=[
                {"ConditionCheck": {
                    "TableName": self._table_name,
                    "Key": values({"PK": "GOV#SETTINGS", "SK": "SETTINGS"}),
                    "ConditionExpression": condition,
                    "ExpressionAttributeNames": {"#data": "data", "#setting": approval_setting},
                    "ExpressionAttributeValues": values({":enabled": True}),
                }},
                {"Put": {
                    "TableName": self._table_name,
                    "Item": values({"PK": f"DECISION#{record_id}", "SK": "AUTO_REGISTRATION",
                                    "data": asdict(decision)}),
                    "ConditionExpression": "attribute_not_exists(PK)",
                }},
            ])
        except ClientError as exc:
            if (exc.response.get("Error", {}).get("Code") == "TransactionCanceledException"
                    and any(reason.get("Code") == "ConditionalCheckFailed"
                            for reason in exc.response.get("CancellationReasons", []))):
                return False
            raise
        return True

    def claim_decision(self, record_id: str, claim: dict) -> bool:
        try:
            self._tbl().put_item(
                Item={"PK": "GOV#DECISIONCLAIM", "SK": f"REC#{record_id}", "data": claim},
                ConditionExpression="attribute_not_exists(PK)",
            )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return False
            raise
        return True

    def get_decision_claim(self, record_id: str) -> dict | None:
        response = self._tbl().get_item(
            Key={"PK": "GOV#DECISIONCLAIM", "SK": f"REC#{record_id}"}, ConsistentRead=True)
        return (response.get("Item") or {}).get("data")

    def mark_decision_unconfirmed(self, record_id: str, token: str) -> bool:
        try:
            self._tbl().update_item(
                Key={"PK": "GOV#DECISIONCLAIM", "SK": f"REC#{record_id}"},
                UpdateExpression="SET #data.#state = :state",
                ConditionExpression="#data.#token = :token",
                ExpressionAttributeNames={"#data": "data", "#state": "state", "#token": "token"},
                ExpressionAttributeValues={":state": "unconfirmed", ":token": token},
            )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return False
            raise
        return True

    def release_decision_claim(self, record_id: str, token: str) -> bool:
        try:
            self._tbl().delete_item(
                Key={"PK": "GOV#DECISIONCLAIM", "SK": f"REC#{record_id}"},
                ConditionExpression="#data.#token = :token",
                ExpressionAttributeNames={"#data": "data", "#token": "token"},
                ExpressionAttributeValues={":token": token},
            )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return False
            raise
        return True

    def list_decisions(self, record_id: str) -> list[DecisionRecord]:
        items = self._query(f"DECISION#{record_id}")
        items.sort(key=lambda it: it["data"]["ts"])
        return [DecisionRecord(**it["data"]) for it in items]

    def all_decisions(self) -> list[tuple[str, DecisionRecord]]:
        out: list[tuple[str, DecisionRecord]] = []
        for it in self._tbl().scan().get("Items", []):
            pk = it.get("PK", "")
            if pk.startswith("DECISION#"):
                out.append((pk[len("DECISION#"):], DecisionRecord(**it["data"])))
        return out

    # --- approval blocks (자동승인 차단 사유, 자산별 최신 1건) ---
    def put_approval_block(self, record_id: str, block: ApprovalBlockRecord) -> None:
        self._put("GOV#APPROVALBLOCK", f"REC#{record_id}", {"data": asdict(block)})

    def get_approval_block(self, record_id: str) -> ApprovalBlockRecord | None:
        resp = self._tbl().get_item(
            Key={"PK": "GOV#APPROVALBLOCK", "SK": f"REC#{record_id}"})
        raw = (resp.get("Item") or {}).get("data")
        if not raw:
            return None
        return ApprovalBlockRecord(
            **{k: v for k, v in raw.items() if k in _APPROVAL_BLOCK_FIELDS})

    def clear_approval_block(self, record_id: str) -> None:
        self._tbl().delete_item(
            Key={"PK": "GOV#APPROVALBLOCK", "SK": f"REC#{record_id}"})

    # --- target tier ---


    def purge_record(self, record_id: str) -> None:
        tbl = self._tbl()
        for pk in (f"SCAN#{record_id}", f"OVERLAP#{record_id}", f"DECISION#{record_id}"):
            for it in self._query(pk):
                tbl.delete_item(Key={"PK": pk, "SK": it["SK"]})
        tbl.delete_item(Key={"PK": "GOV#TARGETTIER", "SK": f"REC#{record_id}"})
        tbl.delete_item(
            Key={"PK": "GOV#MONITORING#SCAN", "SK": f"REC#{record_id}"}
        )
        tbl.delete_item(
            Key={"PK": "GOV#APPROVALBLOCK", "SK": f"REC#{record_id}"}
        )
