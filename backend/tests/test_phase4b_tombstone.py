"""Phase 4B: tombstone deletion, 410 anti-resurrection, storage cleanup
queue, CSV export, audit timeline + chain flag on detail.

Runs on both dialects (SQLite default, real PostGIS via TEST_DATABASE_URL).
"""
from __future__ import annotations

import csv
import io
import uuid

from sqlalchemy import select

from app.audit import verify_audit_chain
from app.models import AuditEvent, Photo, Report, StorageCleanupQueue
from app.routers.reports import retry_storage_cleanup

from .helpers import (
    create_report,
    headers,
    patch_intimation,
    put_photo,
    submit,
    tiny_jpeg_bytes,
)


def _submitted(client, token, payload, **overrides) -> str:
    """Full farmer flow: create -> one photo -> submit."""
    rid = create_report(client, token, {**payload, **overrides})
    photo_id = str(uuid.uuid4())
    res = put_photo(client, rid, token, tiny_jpeg_bytes(), photo_id=photo_id)
    assert res.status_code == 201, res.text
    res = submit(client, rid, token, [photo_id])
    assert res.status_code == 200, res.text
    return rid


def _report_row(db_factory, rid) -> Report:
    db = db_factory()
    row = db.get(Report, rid)
    db.close()
    return row


def _csv_rows(res) -> list[list[str]]:
    return list(csv.reader(io.StringIO(res.text)))


# ------------------------------------------------------------- DELETE gates

class TestTombstoneDelete:
    def test_farmer_token_deletes_and_redacts(
        self, client, db_factory, storage, token, payload
    ):
        rid = _submitted(client, token, payload)
        key = None
        db = db_factory()
        key = db.scalar(select(Photo.storage_key).where(Photo.report_id == rid))
        db.close()
        assert key and (storage.root / key).exists()

        res = client.delete(f"/api/v1/reports/{rid}", headers=headers(token))
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["status"] == "deleted"
        assert body["photos_removed"] == 1
        assert body["queued_for_cleanup"] == 0

        row = _report_row(db_factory, rid)
        assert row.deleted_at is not None
        assert row.farmer_name is None
        assert row.phone is None
        assert row.village is None
        assert row.survey_number is None
        assert row.insurance_application_no is None
        assert row.docket_number is None
        assert row.payload_hash is None
        assert row.upload_token_hash is not None  # survives: auth -> 410

        db = db_factory()
        assert db.scalar(select(Photo.id).where(Photo.report_id == rid)) is None
        last = db.scalars(
            select(AuditEvent)
            .where(AuditEvent.report_id == rid)
            .order_by(AuditEvent.seq.desc())
        ).first()
        assert str(getattr(last.action, "value", last.action)) == "REPORT_REDACTED"
        assert str(getattr(last.actor, "value", last.actor)) == "FARMER"
        assert verify_audit_chain(db, rid) is True
        db.close()
        assert not (storage.root / key).exists()

    def test_officer_jwt_deletes(
        self, client, db_factory, officer_headers, token, payload
    ):
        rid = _submitted(client, token, payload)
        res = client.delete(f"/api/v1/reports/{rid}", headers=officer_headers)
        assert res.status_code == 200, res.text
        row = _report_row(db_factory, rid)
        assert row.deleted_at is not None
        db = db_factory()
        last = db.scalars(
            select(AuditEvent)
            .where(AuditEvent.report_id == rid)
            .order_by(AuditEvent.seq.desc())
        ).first()
        assert str(getattr(last.actor, "value", last.actor)) == "OFFICER"
        db.close()

    def test_demo_officer_forbidden(
        self, client, demo_headers, token, payload
    ):
        rid = _submitted(client, token, payload)
        res = client.delete(f"/api/v1/reports/{rid}", headers=demo_headers)
        assert res.status_code == 403, res.text

    def test_invalid_jwt_never_falls_back_to_upload_token(
        self, client, db_factory, token, payload
    ):
        """Authorization present but wrong -> 401, even with a VALID
        X-Upload-Token alongside (guardrail: no token fallback)."""
        rid = _submitted(client, token, payload)
        h = {**headers(token), "Authorization": "Bearer not-a-jwt"}
        res = client.delete(f"/api/v1/reports/{rid}", headers=h)
        assert res.status_code == 401, res.text
        assert _report_row(db_factory, rid).deleted_at is None

        res = client.delete(
            f"/api/v1/reports/{rid}",
            headers={**headers(token), "Authorization": "Basic Zm9v"},
        )
        assert res.status_code == 401, res.text
        assert _report_row(db_factory, rid).deleted_at is None

    def test_bad_farmer_token_forbidden(self, client, db_factory, token, payload):
        rid = _submitted(client, token, payload)
        res = client.delete(
            f"/api/v1/reports/{rid}", headers=headers("x" * 64)
        )
        assert res.status_code == 403, res.text
        assert _report_row(db_factory, rid).deleted_at is None

    def test_no_credentials_forbidden(self, client, token, payload):
        rid = _submitted(client, token, payload)
        res = client.delete(f"/api/v1/reports/{rid}")
        assert res.status_code == 403, res.text

    def test_unknown_report_404(self, client, officer_headers, token, payload):
        _submitted(client, token, payload)
        missing = str(uuid.uuid4())
        res = client.delete(f"/api/v1/reports/{missing}", headers=officer_headers)
        assert res.status_code == 404, res.text
        res = client.delete(
            f"/api/v1/reports/{missing}", headers=headers(token)
        )
        assert res.status_code == 404, res.text

    def test_repeat_delete_410(self, client, officer_headers, token, payload):
        rid = _submitted(client, token, payload)
        assert (
            client.delete(f"/api/v1/reports/{rid}", headers=officer_headers).status_code
            == 200
        )
        res = client.delete(f"/api/v1/reports/{rid}", headers=officer_headers)
        assert res.status_code == 410, res.text
        res = client.delete(f"/api/v1/reports/{rid}", headers=headers(token))
        assert res.status_code == 410, res.text


# ---------------------------------------------------- anti-resurrection 410

class TestAntiResurrection:
    def test_every_write_after_delete_is_410(
        self, client, officer_headers, token, payload
    ):
        rid = _submitted(client, token, payload)
        assert (
            client.delete(f"/api/v1/reports/{rid}", headers=officer_headers).status_code
            == 200
        )

        # Farmer writes: valid token authenticates, then 410.
        res = client.put(
            f"/api/v1/reports/{rid}", json=payload, headers=headers(token)
        )
        assert res.status_code == 410, res.text
        res = put_photo(client, rid, token, tiny_jpeg_bytes(), kind="CLOSEUP")
        assert res.status_code == 410, res.text
        res = submit(client, rid, token, [str(uuid.uuid4())])
        assert res.status_code == 410, res.text
        res = patch_intimation(client, rid, token, "2026-12-02T10:00:00Z")
        assert res.status_code == 410, res.text

        # Officer write: auth first, then 410.
        res = client.patch(
            f"/api/v1/reports/{rid}/status",
            json={"review_status": "REVIEWED"},
            headers=officer_headers,
        )
        assert res.status_code == 410, res.text

        # Repeat DELETE -> 410 (both auth styles).
        assert (
            client.delete(f"/api/v1/reports/{rid}", headers=officer_headers).status_code
            == 410
        )
        assert (
            client.delete(f"/api/v1/reports/{rid}", headers=headers(token)).status_code
            == 410
        )

        # Invalid auth still answers 403/401 - never 410.
        res = client.put(
            f"/api/v1/reports/{rid}", json=payload, headers=headers("z" * 64)
        )
        assert res.status_code == 403, res.text

        # Reads: detail 410; list never shows the tombstone (even with
        # include_incomplete=true).
        res = client.get(f"/api/v1/reports/{rid}", headers=officer_headers)
        assert res.status_code == 410, res.text
        res = client.get(
            "/api/v1/reports?include_incomplete=true", headers=officer_headers
        )
        assert res.status_code == 200
        assert all(item["id"] != rid for item in res.json()["items"])

    def test_detail_410_after_farmer_delete(
        self, client, officer_headers, token, payload
    ):
        rid = _submitted(client, token, payload)
        assert (
            client.delete(f"/api/v1/reports/{rid}", headers=headers(token)).status_code
            == 200
        )
        res = client.get(f"/api/v1/reports/{rid}", headers=officer_headers)
        assert res.status_code == 410, res.text


# ------------------------------------------------- storage cleanup queue

class TestStorageCleanupQueue:
    def test_storage_failure_queues_then_retry_clears(
        self, client, db_factory, storage, officer_headers, token, payload, monkeypatch
    ):
        rid = _submitted(client, token, payload)
        db = db_factory()
        key = db.scalar(select(Photo.storage_key).where(Photo.report_id == rid))
        db.close()
        assert key and (storage.root / key).exists()

        def boom(_key: str) -> None:
            raise OSError("disk full")

        monkeypatch.setattr(storage, "delete_photo_bytes", boom)
        res = client.delete(f"/api/v1/reports/{rid}", headers=officer_headers)
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["photos_removed"] == 0
        assert body["queued_for_cleanup"] == 1
        assert (storage.root / key).exists()  # file survived the failed delete

        db = db_factory()
        row = db.scalar(
            select(StorageCleanupQueue).where(StorageCleanupQueue.storage_key == key)
        )
        assert row is not None
        assert row.done is False
        assert "disk full" in (row.last_error or "")
        db.close()

        # Heal storage, replay the queue (explicit-commit helper).
        monkeypatch.undo()
        db = db_factory()
        result = retry_storage_cleanup(db, storage)
        assert result == {"processed": 1, "deleted": 1, "failed": 0}
        row = db.scalar(
            select(StorageCleanupQueue).where(StorageCleanupQueue.storage_key == key)
        )
        assert row.done is True
        assert row.last_error is None
        db.close()
        assert not (storage.root / key).exists()

    def test_retry_increments_attempts_while_broken(
        self, db_factory, storage, monkeypatch
    ):
        db = db_factory()
        db.add(
            StorageCleanupQueue(
                storage_key="reports/a/b/c.jpg", report_id=None, last_error=""
            )
        )
        db.commit()

        def boom(_key: str) -> None:
            raise OSError("still broken")

        monkeypatch.setattr(storage, "delete_photo_bytes", boom)
        result = retry_storage_cleanup(db, storage)
        assert result == {"processed": 1, "deleted": 0, "failed": 1}
        row = db.scalar(select(StorageCleanupQueue))
        assert row.attempts == 1
        assert row.done is False
        assert "still broken" in row.last_error
        db.close()


# ------------------------------------------------------------ CSV export

class TestCsvExport:
    def _create(self, client, token, payload, **overrides) -> str:
        return _submitted(client, token, payload, **overrides)

    def test_export_csv_ok_and_not_shadowed_by_path_param(
        self, client, officer_headers, token, payload
    ):
        rid = self._create(client, token, payload)
        res = client.get("/api/v1/reports/export.csv", headers=officer_headers)
        # If the route were registered BELOW /reports/{id} this would be a
        # 422 (UUID parse) instead of CSV.
        assert res.status_code == 200, res.text
        assert res.headers["content-type"].startswith("text/csv")
        assert "attachment" in res.headers["content-disposition"]
        rows = _csv_rows(res)
        assert rows[0][:3] == ["report_id", "farmer_name", "phone"]
        data = next(r for r in rows[1:] if r[0] == rid)
        assert "Test Farmer" in data

    def test_export_csv_sanitizes_formula_cells(
        self, client, officer_headers, token, payload
    ):
        rid = self._create(
            client,
            token,
            payload,
            farmer_name='=HYPERLINK("http://evil","click")',
            village=" -cmd",
            survey_number="-2+3",
            insurance_application_no="@SUM(1)",
        )
        res = client.get("/api/v1/reports/export.csv", headers=officer_headers)
        assert res.status_code == 200, res.text
        rows = _csv_rows(res)
        data = next(r for r in rows[1:] if r[0] == rid)
        assert data[1].startswith("'=HYPERLINK")  # farmer_name
        assert data[4].startswith("' -cmd")  # village (leading space)
        assert data[5].startswith("'-2+3")  # survey_number
        assert data[9].startswith("'@SUM(1)")  # insurance_application_no

    def test_export_csv_demo_forbidden(self, client, demo_headers, token, payload):
        self._create(client, token, payload)
        res = client.get("/api/v1/reports/export.csv", headers=demo_headers)
        assert res.status_code == 403, res.text

    def test_export_csv_requires_valid_jwt(
        self, client, token, payload
    ):
        self._create(client, token, payload)
        res = client.get("/api/v1/reports/export.csv")
        assert res.status_code == 401, res.text
        res = client.get(
            "/api/v1/reports/export.csv",
            headers={"Authorization": "Bearer garbage"},
        )
        assert res.status_code == 401, res.text

    def test_export_csv_respects_filters_and_excludes_tombstones(
        self, client, officer_headers, token, payload
    ):
        rid = self._create(client, token, payload)
        # Second report in a different district.
        rid2 = self._create(client, token, payload, district="KHORDHA")
        res = client.get(
            "/api/v1/reports/export.csv?district=KHORDHA", headers=officer_headers
        )
        assert res.status_code == 200
        ids = [r[0] for r in _csv_rows(res)[1:]]
        assert rid2 in ids and rid not in ids

        assert (
            client.delete(f"/api/v1/reports/{rid2}", headers=officer_headers).status_code
            == 200
        )
        res = client.get("/api/v1/reports/export.csv", headers=officer_headers)
        ids = [r[0] for r in _csv_rows(res)[1:]]
        assert rid2 not in ids


# ------------------------------------------- audit timeline on detail

class TestDetailAudit:
    def test_detail_includes_timeline_and_valid_chain(
        self, client, officer_headers, token, payload
    ):
        rid = _submitted(client, token, payload)
        res = client.get(f"/api/v1/reports/{rid}", headers=officer_headers)
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["audit_chain_valid"] is True
        events = body["audit_events"]
        actions = [e["action"] for e in events]
        assert actions == ["REPORT_CREATED", "REPORT_SUBMITTED"]
        assert events[0]["prev_hash"] == "GENESIS"
        assert [e["seq"] for e in events] == [1, 2]
        # Chain linkage: each prev_hash equals the previous row's hash.
        assert events[1]["prev_hash"] == events[0]["hash"]
        for e in events:
            assert e["actor"] in {"FARMER", "OFFICER", "SYSTEM"}
            assert isinstance(e["details"], dict)
            assert len(e["hash"]) == 64
            assert e["created_at"]

    def test_chain_flag_false_after_tamper(
        self, client, db_factory, officer_headers, token, payload
    ):
        rid = _submitted(client, token, payload)
        res = client.get(f"/api/v1/reports/{rid}", headers=officer_headers)
        assert res.json()["audit_chain_valid"] is True

        db = db_factory()
        event = db.scalars(
            select(AuditEvent)
            .where(AuditEvent.report_id == rid)
            .order_by(AuditEvent.seq)
        ).first()
        event.details = {"photo_count": 999}  # tamper after the fact
        db.commit()
        db.close()

        res = client.get(f"/api/v1/reports/{rid}", headers=officer_headers)
        assert res.status_code == 200
        assert res.json()["audit_chain_valid"] is False
