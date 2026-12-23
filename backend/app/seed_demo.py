"""Demo seeder (Tier 1).

``python -m app.seed_demo [--force]`` inserts six clearly-labelled sample
reports so a fresh public demo has something to open on day one. Manual
only: not called from ``main.py``, Alembic, or pytest fixtures.

* ``is_seed=True`` — the 24 h purge never touches these rows.
* Stable UUIDs — a second run skips ids that already exist.
* Flood signals are computed with ``evaluate_flood_signal`` after
  ``ensure_sample_zones``, not hardcoded. Coordinates below were probed
  on both the Python geometry helpers and PostGIS 17.
* Photos are structured JPEGs (not flat gradients). The duplicate pair is
  a frequency image and the same image with one cell set to white; dHash
  Hamming is asserted ``<= 6`` before insert, and a low-entropy hash is
  refused.
* Audit chain matches the live routes: ``REPORT_CREATED {}``,
  ``REPORT_SUBMITTED {"photo_count": 1}`` (same details ``reports.py``
  writes — a count, not PII), then ``STATUS_UPDATED`` on non-PENDING rows.
* ``consent_at`` + ``consent_version`` (there is no ``consent_accepted_at``).
  Capture source is ``UNKNOWN`` (the enum has no ``SEEDED``).
"""
from __future__ import annotations

import argparse
import io
import json
import logging
from datetime import datetime, timedelta, timezone

from PIL import Image
from sqlalchemy.orm import Session

from .audit import append_audit, latest_audit, verify_audit_chain
from .config import settings
from .constants import SEED_EVENT_ID
from .flood import ensure_sample_zones, evaluate_flood_signal
from .hashing import sha256_hex
from .models import AuditAction, AuditActor, Event, Photo, Report
from .storage import get_storage
from .trust import dhash_from_bytes, hamming_hex, is_low_entropy_hash, time_flag

log = logging.getLogger("app.seed_demo")

CONSENT_VERSION = "2026-12-16.2"
DUPLICATE_MAX_HAMMING = 6

# Probed 2026-12-19 against SAMPLE_ZONES (SQLite helpers and PostGIS).
# Do not nudge these without re-running evaluate_flood_signal.
_INSIDE = (19.90, 85.90)       # Puri coastal belt
_NEAR = (19.679, 85.940)       # ~111 m south of that polygon
_OUTSIDE = (21.47, 83.97)      # Sambalpur, far inland
_CUTTACK = (20.45, 85.90)      # inside the Mahanadi sample polygon
_KHORDHA = (20.18, 85.62)      # outside every sample polygon

SEEDS = (
    {
        "id": "5eed0000-0000-4000-8000-000000000001",
        "photo_id": "5eed0000-0000-4000-8000-000000000011",
        "role": "inside",
        "district": "PURI",
        "locale": "en",
        "review": "PENDING",
        "point": _INSIDE,
        "expect_signal": "INSIDE_FLOOD_ZONE",
        "crop": "PADDY",
        "claim": "INSURED_PMFBY",
        "phone": "9000000001",
        "name": "Demo Farmer 01",
        "time_mismatch": False,
        "duplicate": False,
    },
    {
        "id": "5eed0000-0000-4000-8000-000000000002",
        "photo_id": "5eed0000-0000-4000-8000-000000000012",
        "role": "near",
        "district": "PURI",
        "locale": "hi",
        "review": "REVIEWED",
        "point": _NEAR,
        "expect_signal": "NEAR_FLOOD_ZONE",
        "crop": "MAIZE",
        "claim": "INSURED_PMFBY",
        "phone": "9000000002",
        "name": "Demo Farmer 02",
        "time_mismatch": False,
        "duplicate": False,
    },
    {
        "id": "5eed0000-0000-4000-8000-000000000003",
        "photo_id": "5eed0000-0000-4000-8000-000000000013",
        "role": "outside",
        "district": "SAMBALPUR",
        "locale": "or",
        "review": "NEEDS_FOLLOWUP",
        "point": _OUTSIDE,
        "expect_signal": "OUTSIDE_FLOOD_ZONE",
        "crop": "GROUNDNUT",
        "claim": "UNINSURED_RELIEF",
        "phone": "9000000003",
        "name": "Demo Farmer 03",
        "time_mismatch": False,
        "duplicate": False,
    },
    {
        "id": "5eed0000-0000-4000-8000-000000000004",
        "photo_id": "5eed0000-0000-4000-8000-000000000014",
        "role": "time",
        "district": "CUTTACK",
        "locale": "en",
        "review": "PENDING",
        "point": _CUTTACK,
        "expect_signal": "INSIDE_FLOOD_ZONE",
        "crop": "PADDY",
        "claim": "INSURED_PMFBY",
        "phone": "9000000004",
        "name": "Demo Farmer 04",
        "time_mismatch": True,
        "duplicate": False,
    },
    {
        "id": "5eed0000-0000-4000-8000-000000000005",
        "photo_id": "5eed0000-0000-4000-8000-000000000015",
        "role": "dup-a",
        "district": "KHORDHA",
        "locale": "hi",
        "review": "PENDING",
        "point": _KHORDHA,
        "expect_signal": "OUTSIDE_FLOOD_ZONE",
        "crop": "PADDY",
        "claim": "INSURED_PMFBY",
        "phone": "9000000005",
        "name": "Demo Farmer 05",
        "time_mismatch": False,
        "duplicate": "a",
    },
    {
        "id": "5eed0000-0000-4000-8000-000000000006",
        "photo_id": "5eed0000-0000-4000-8000-000000000016",
        "role": "dup-b",
        "district": "KHORDHA",
        "locale": "or",
        "review": "REVIEWED",
        "point": _KHORDHA,
        "expect_signal": "OUTSIDE_FLOOD_ZONE",
        "crop": "PADDY",
        "claim": "INSURED_PMFBY",
        "phone": "9000000006",
        "name": "Demo Farmer 06",
        "time_mismatch": False,
        "duplicate": "b",
    },
)


def structured_jpeg(offset: int = 7) -> bytes:
    """Triangle-wave stripes. dHash popcount is mid-range, not low-entropy."""
    img = Image.new("L", (64, 64))
    px = img.load()
    for y in range(64):
        for x in range(64):
            t = (x + offset) % 64
            px[x, y] = t * 4 if t < 32 else (63 - t) * 4
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=95)
    return buf.getvalue()


def duplicate_pair() -> tuple[bytes, bytes]:
    """A frequency JPEG and a one-cell edit of it. Hamming stays <= 6."""
    def render(brighten: bool) -> bytes:
        img = Image.new("L", (96, 96))
        px = img.load()
        for y in range(96):
            for x in range(96):
                t = ((x * 3) + (y // 12) + 7) % 64
                px[x, y] = t * 4 if t < 32 else (63 - t) * 4
        if brighten:
            for y in range(0, 12):
                for x in range(36, 48):
                    px[x, y] = 255
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=92)
        return buf.getvalue()

    return render(False), render(True)


def _jpeg_for(spec: dict, pair: tuple[bytes, bytes]) -> bytes:
    if spec["duplicate"] == "a":
        return pair[0]
    if spec["duplicate"] == "b":
        return pair[1]
    # Distinct offsets so the four non-duplicate photos are not near-copies.
    return structured_jpeg({"inside": 7, "near": 19, "outside": 28, "time": 41}[spec["role"]])


def seed_demo(db: Session, storage=None, *, force: bool = False) -> dict:
    """Insert any missing sample reports. Callers own the session."""
    if not settings.demo_mode and not force:
        return {"created": 0, "skipped": 0, "refused": "demo_mode_off"}

    event = db.get(Event, SEED_EVENT_ID)
    if event is None:
        raise RuntimeError(
            f"seed event {SEED_EVENT_ID} is missing — run `alembic upgrade head` first"
        )
    ensure_sample_zones(db, SEED_EVENT_ID)

    pair = duplicate_pair()
    pair_hashes = [dhash_from_bytes(b) for b in pair]
    if any(h is None or is_low_entropy_hash(h) for h in pair_hashes):
        raise RuntimeError(f"duplicate pair hashed low-entropy: {pair_hashes}")
    distance = hamming_hex(pair_hashes[0], pair_hashes[1])
    if distance > DUPLICATE_MAX_HAMMING:
        raise RuntimeError(f"duplicate pair Hamming {distance} exceeds {DUPLICATE_MAX_HAMMING}")

    store = storage or get_storage()
    now = datetime.now(timezone.utc)
    created = 0
    skipped = 0

    for spec in SEEDS:
        if db.get(Report, spec["id"]) is not None:
            skipped += 1
            continue
        _insert_one(db, store, spec, _jpeg_for(spec, pair), now)
        if not verify_audit_chain(db, spec["id"]):
            raise RuntimeError(f"audit chain failed for {spec['id']}")
        db.commit()
        created += 1

    return {
        "created": created,
        "skipped": skipped,
        "refused": None,
        "duplicate_hamming": distance,
    }


def _insert_one(db: Session, storage, spec: dict, data: bytes, now: datetime) -> None:
    damage_at = now - timedelta(hours=6)
    captured_at = damage_at - timedelta(days=3) if spec["time_mismatch"] else damage_at + timedelta(hours=1)
    lat, lon = spec["point"]

    server_sha = sha256_hex(data)
    photo_dhash = dhash_from_bytes(data)
    if photo_dhash is None or is_low_entropy_hash(photo_dhash):
        raise RuntimeError(f"{spec['role']} JPEG hashed low-entropy ({photo_dhash})")

    flag = time_flag(captured_at, damage_at)
    trust_flags = {"time": flag} if flag else {}
    if spec["time_mismatch"] and flag != "CAPTURED_BEFORE_DAMAGE":
        raise RuntimeError(f"time-mismatch photo flagged {flag}, expected CAPTURED_BEFORE_DAMAGE")

    signal = evaluate_flood_signal(db, SEED_EVENT_ID, [(lat, lon)], ignore_sample=False)
    if signal != spec["expect_signal"]:
        raise RuntimeError(f"{spec['role']} flood signal {signal} != {spec['expect_signal']}")

    storage_key = f"reports/{spec['id']}/{spec['photo_id']}/{server_sha}.jpg"
    storage.save_photo_bytes(storage_key, data)

    report = Report(
        id=spec["id"],
        upload_token_hash=sha256_hex(f"demo-seed-token-{spec['id']}".encode("utf-8")),
        payload_hash=sha256_hex(f"demo-seed-payload-{spec['role']}".encode("utf-8")),
        is_seed=True,
        event_id=SEED_EVENT_ID,
        farmer_name=spec["name"],
        phone=spec["phone"],
        district=spec["district"],
        village=f"Samplepur {spec['role']}",
        survey_number=f"DEMO/{spec['role']}",
        tenure="OWNER",
        crop_type=spec["crop"],
        claim_type=spec["claim"],
        insurance_application_no=f"DEMO-APP-{spec['role']}",
        damage_observed_at=damage_at,
        damaged_area_acres=1.25,
        estimated_loss_pct=40,
        filed_by_helper=False,
        submitted_locale=spec["locale"],
        consent_at=damage_at,
        consent_version=CONSENT_VERSION,
        received_at=now,
        review_status="PENDING",
        submitted_at=now,
        flood_signal=signal,
    )
    db.add(report)
    db.flush()
    db.add(
        Photo(
            id=spec["photo_id"],
            report_id=spec["id"],
            kind="WIDE",
            storage_key=storage_key,
            location_lat=lat,
            location_lon=lon,
            gps_accuracy_m=8.0,
            captured_at=captured_at,
            capture_source="UNKNOWN",
            client_sha256=server_sha,
            server_sha256=server_sha,
            dhash=photo_dhash,
            client_exif_captured_at=captured_at,
            trust_flags=trust_flags,
        )
    )
    db.flush()

    if latest_audit(db, spec["id"]) is None:
        append_audit(db, report, AuditActor.FARMER, AuditAction.REPORT_CREATED, {})
        db.flush()
        append_audit(
            db,
            report,
            AuditActor.FARMER,
            AuditAction.REPORT_SUBMITTED,
            {"photo_count": 1},
        )
        if spec["review"] != "PENDING":
            db.flush()
            report.review_status = spec["review"]
            append_audit(
                db,
                report,
                AuditActor.OFFICER,
                AuditAction.STATUS_UPDATED,
                {"review_status": spec["review"], "previous_status": "PENDING"},
            )
    db.flush()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Insert the six demo sample reports (idempotent).")
    parser.add_argument(
        "--force",
        action="store_true",
        help="insert even when DEMO_MODE is off",
    )
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    if not settings.demo_mode and not args.force:
        log.error("DEMO_MODE is off — refusing to seed sample reports (pass --force to override)")
        print(json.dumps({"created": 0, "skipped": 0, "refused": "demo_mode_off"}))
        return 2

    from .db import DatabaseUrlError, SessionLocal

    try:
        db = SessionLocal()
    except DatabaseUrlError:
        print(json.dumps({"created": 0, "skipped": 0, "refused": "database_url_empty"}))
        return 2
    try:
        stats = seed_demo(db, force=args.force)
    finally:
        db.close()
    print(json.dumps(stats))
    return 0


if __name__ == "__main__":  # pragma: no cover - exercised in tests via main()
    raise SystemExit(main())
