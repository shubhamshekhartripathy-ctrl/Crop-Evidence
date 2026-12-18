"""Phase 6: 24-hour demo purge + queue consumer (decision D6) - both dialects.

Proves: old non-seed reports are redacted with the exact phase-4B logic
(PII + payload_hash nulled, photo rows/files gone, REPORT_REDACTED/SYSTEM
audit), recent reports and is_seed samples are never touched, the guard
refuses outside DEMO_MODE unless forced, the storage cleanup queue drains,
flood_zones are untouched, and the HTTP endpoint fails closed while
PURGE_SECRET is unset.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import text

from app.config import settings
from app.constants import SEED_EVENT_ID
from app.models import AuditEvent, Photo, Report, StorageCleanupQueue
from app.purge import purge_expired_demo_data

from .helpers import create_report, insert_test_zone, put_photo_meta, tiny_jpeg_bytes


def _age(db_factory, rid: str, hours: int = 48, seed: bool | None = None) -> None:
    """Push a report's received_at (the purge age column, D25) into the past."""
    db = db_factory()
    report = db.get(Report, rid)
    report.received_at = datetime.now(timezone.utc) - timedelta(hours=hours)
    if seed is not None:
        report.is_seed = seed
    db.commit()
    db.close()


def _stats(db_factory, storage, **kwargs) -> dict:
    db = db_factory()
    try:
        return purge_expired_demo_data(db, storage=storage, **kwargs)
    finally:
        db.close()


# ------------------------------------------------------------------- core


def test_purge_redacts_old_non_seed(client, token, payload, db_factory, storage):
    rid = create_report(client, token, payload)
    res, _ = put_photo_meta(client, rid, token, tiny_jpeg_bytes((9, 9, 9)), kind="WIDE")
    assert res.status_code == 201
    files_before = [p for p in storage.root.rglob("*") if p.is_file()]
    assert files_before, "photo file should exist before the purge"
    _age(db_factory, rid, hours=48)

    stats = _stats(db_factory, storage)
    assert stats["refused"] is False
    assert stats["purged"] == 1
    assert stats["skipped_concurrent"] == 0

    db = db_factory()
    report = db.get(Report, rid)
    # exact phase-4B redaction
    assert report.deleted_at is not None
    assert report.farmer_name is None
    assert report.phone is None
    assert report.village is None
    assert report.survey_number is None
    assert report.insurance_application_no is None
    assert report.docket_number is None
    assert report.payload_hash is None
    assert report.upload_token_hash  # deliberately survives (D11)
    assert db.query(Photo).filter_by(report_id=rid).count() == 0
    audits = db.query(AuditEvent).filter_by(report_id=rid).all()
    assert any(
        a.action == "REPORT_REDACTED" and a.actor == "SYSTEM" for a in audits
    ), [(a.action, a.actor) for a in audits]
    db.close()
    files_after = [p for p in storage.root.rglob("*") if p.is_file()]
    assert files_after == []  # storage file deleted post-commit


def test_purge_keeps_recent_and_seed_reports(
    client, token, payload, db_factory, storage
):
    recent = create_report(client, token, payload)
    seeded = create_report(client, token, {**payload, "phone": "9876500910"})
    _age(db_factory, seeded, hours=48, seed=True)

    stats = _stats(db_factory, storage)
    assert stats["purged"] == 0  # recent non-seed AND old seed both survive

    db = db_factory()
    for rid in (recent, seeded):
        report = db.get(Report, rid)
        assert report.deleted_at is None, rid
        assert report.farmer_name is not None, rid
    db.close()


def test_purge_refused_when_demo_disabled(
    client, token, payload, db_factory, storage, monkeypatch
):
    rid = create_report(client, token, payload)
    _age(db_factory, rid, hours=48)
    monkeypatch.setattr(settings, "demo_mode", False)

    stats = _stats(db_factory, storage)
    assert stats["refused"] is True
    assert stats["purged"] == 0
    db = db_factory()
    assert db.get(Report, rid).deleted_at is None  # untouched
    db.close()

    # explicit force override still runs the redaction
    forced = _stats(db_factory, storage, force=True)
    assert forced["refused"] is False and forced["purged"] == 1


def test_purge_drains_cleanup_queue(client, db_factory, storage):
    db = db_factory()
    db.add(
        StorageCleanupQueue(
            storage_key="reports/gone/ghost/deadbeef.jpg",
            report_id=None,
            last_error="file already missing",
        )
    )
    db.commit()
    db.close()

    stats = _stats(db_factory, storage)
    assert stats["queue_drained"] == {"processed": 1, "deleted": 1, "failed": 0}

    db = db_factory()
    row = db.query(StorageCleanupQueue).one()
    assert row.done is True
    db.close()


def test_purge_is_idempotent_and_dry_run_safe(
    client, token, payload, db_factory, storage
):
    rid = create_report(client, token, payload)
    _age(db_factory, rid, hours=48)

    dry = _stats(db_factory, storage, dry_run=True)
    assert dry["dry_run"] is True and dry["purged"] == 1
    db = db_factory()
    assert db.get(Report, rid).deleted_at is None  # dry run touched nothing
    db.close()

    first = _stats(db_factory, storage)
    second = _stats(db_factory, storage)
    assert first["purged"] == 1
    assert second["purged"] == 0 and second["refused"] is False


def test_purge_never_touches_flood_zones(client, token, payload, db_factory, storage):
    rid = create_report(client, token, payload)
    _age(db_factory, rid, hours=48)
    db = db_factory()
    insert_test_zone(db, SEED_EVENT_ID, 19.90, 86.00)
    zones_before = db.execute(text("SELECT count(*) FROM flood_zones")).scalar()
    db.close()

    stats = _stats(db_factory, storage)
    assert stats["purged"] == 1

    db = db_factory()
    zones_after = db.execute(text("SELECT count(*) FROM flood_zones")).scalar()
    db.close()
    assert zones_after == zones_before >= 1


# ---------------------------------------------------------------- endpoint


def test_admin_purge_endpoint_fail_closed(
    client, token, payload, db_factory, monkeypatch
):
    # 1) PURGE_SECRET unset (default): every request 403, even a matching
    #    empty header - an empty configured secret must never match.
    assert settings.purge_secret == ""
    res = client.post("/api/v1/admin/purge", headers={"X-Purge-Secret": ""})
    assert res.status_code == 403
    res = client.post("/api/v1/admin/purge", headers={"X-Purge-Secret": "anything"})
    assert res.status_code == 403
    res = client.post("/api/v1/admin/purge")
    assert res.status_code == 403

    # 2) configured secret: wrong -> 403, right -> 200 with real purge
    monkeypatch.setattr(settings, "purge_secret", "s3cret-value")
    res = client.post("/api/v1/admin/purge", headers={"X-Purge-Secret": "wrong"})
    assert res.status_code == 403

    rid = create_report(client, token, payload)
    _age(db_factory, rid, hours=48)
    res = client.post(
        "/api/v1/admin/purge", headers={"X-Purge-Secret": "s3cret-value"}
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["refused"] is False and body["purged"] == 1

    # 3) demo_mode off (even with the right secret) -> 403
    monkeypatch.setattr(settings, "demo_mode", False)
    res = client.post(
        "/api/v1/admin/purge", headers={"X-Purge-Secret": "s3cret-value"}
    )
    assert res.status_code == 403
