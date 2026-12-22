"""Tier 1 demo seeder. Runs on SQLite and, when TEST_DATABASE_URL is set, PostGIS.

The seeder is not invoked from a fixture. These tests call ``seed_demo``
directly so a normal pytest run stays side-effect free.
"""
from datetime import datetime, timezone

from sqlalchemy import select

from app.audit import verify_audit_chain
from app.config import settings
from app.models import AuditAction, AuditEvent, Photo, Report
from app.routers.officer import DUPLICATE_MAX_HAMMING
from app.seed_demo import SEEDS, seed_demo
from app.trust import hamming_hex, is_low_entropy_hash


def _chain(db, report_id):
    assert verify_audit_chain(db, report_id) is True
    return db.execute(
        select(AuditEvent).where(AuditEvent.report_id == report_id).order_by(AuditEvent.seq)
    ).scalars().all()


def test_seed_creates_six_labelled_samples(db_factory, storage):
    db = db_factory()
    stats = seed_demo(db, storage)
    assert stats["refused"] is None
    assert stats["created"] == 6
    assert stats["duplicate_hamming"] <= DUPLICATE_MAX_HAMMING

    hashes = {}
    for spec in SEEDS:
        report = db.get(Report, spec["id"])
        assert report is not None
        assert report.is_seed is True
        assert report.review_status == spec["review"]
        assert report.flood_signal == spec["expect_signal"]
        assert report.submitted_locale == spec["locale"]
        assert report.district == spec["district"]
        assert report.submitted_at is not None
        assert report.deleted_at is None
        for column in (
            "upload_token_hash",
            "payload_hash",
            "received_at",
            "submitted_at",
            "consent_version",
            "consent_at",
        ):
            assert getattr(report, column) not in (None, ""), column

        photo = db.scalar(select(Photo).where(Photo.report_id == spec["id"]))
        assert photo is not None and photo.id == spec["photo_id"]
        assert photo.kind == "WIDE"
        assert photo.capture_source == "UNKNOWN"
        assert photo.dhash and not is_low_entropy_hash(photo.dhash)
        assert storage.path_for(photo.storage_key).is_file()
        hashes[spec["role"]] = photo.dhash

        if spec["time_mismatch"]:
            assert photo.trust_flags.get("time") == "CAPTURED_BEFORE_DAMAGE"
        else:
            assert photo.trust_flags.get("time") != "CAPTURED_BEFORE_DAMAGE"

        chain = _chain(db, spec["id"])
        actions = [e.action for e in chain]
        submitted = next(e for e in chain if e.action == AuditAction.REPORT_SUBMITTED.value)
        assert submitted.details == {"photo_count": 1}
        blob = str(submitted.details)
        assert spec["phone"] not in blob and spec["name"] not in blob
        if spec["review"] == "PENDING":
            assert actions == [
                AuditAction.REPORT_CREATED.value,
                AuditAction.REPORT_SUBMITTED.value,
            ]
        else:
            assert actions[-1] == AuditAction.STATUS_UPDATED.value
            assert chain[-1].details == {
                "review_status": spec["review"],
                "previous_status": "PENDING",
            }
            assert spec["phone"] not in str(chain[-1].details)

    assert hamming_hex(hashes["dup-a"], hashes["dup-b"]) <= DUPLICATE_MAX_HAMMING
    assert not is_low_entropy_hash(hashes["dup-a"])
    assert not is_low_entropy_hash(hashes["dup-b"])
    db.close()


def test_seed_is_idempotent(db_factory, storage):
    db = db_factory()
    first = seed_demo(db, storage)
    second = seed_demo(db, storage)
    assert first["created"] == 6
    assert second["created"] == 0
    assert second["skipped"] == 6
    assert len(db.scalars(select(Report).where(Report.is_seed.is_(True))).all()) == 6
    assert len(db.scalars(select(Photo)).all()) == 6
    for spec in SEEDS:
        assert verify_audit_chain(db, spec["id"]) is True
    db.close()


def test_seed_survives_purge(db_factory, storage):
    from app.purge import purge_expired_demo_data

    db = db_factory()
    seed_demo(db, storage)
    for spec in SEEDS:
        report = db.get(Report, spec["id"])
        report.received_at = datetime(2020, 1, 1, tzinfo=timezone.utc)
    db.commit()

    stats = purge_expired_demo_data(db, hours=24)
    db.expire_all()
    assert stats["purged"] == 0
    for spec in SEEDS:
        report = db.get(Report, spec["id"])
        assert report.deleted_at is None
        assert report.farmer_name == spec["name"]
    db.close()


def test_seed_refuses_when_demo_mode_off(db_factory, storage, monkeypatch):
    from app.seed_demo import main

    monkeypatch.setattr(settings, "demo_mode", False)
    db = db_factory()
    stats = seed_demo(db, storage)
    assert stats["refused"] == "demo_mode_off"
    assert stats["created"] == 0
    assert db.scalar(select(Report).where(Report.is_seed.is_(True))) is None
    assert main([]) == 2
    # --force is the documented override, matching the purge CLI.
    forced = seed_demo(db, storage, force=True)
    assert forced["created"] == 6
    db.close()
