"""Report write paths.

Conflict order on EVERY write (spec section 5):
    missing row (404) -> token (403) -> deleted (410) -> state checks (200 | 409)
    * 404 precedes 403 only when no row exists to hold a token hash - nothing
      is leaked about *existing* reports, which always answer 403 first.

Idempotency:
    PUT report   : INSERT ... ON CONFLICT (id) DO NOTHING + read-back verify
                   (psycopg reports rowcount -1 for ON CONFLICT - see db.py).
    PUT photo    : same id + same bytes -> 200 | different bytes -> 409.
                   After submit: only retries of stored photos -> 200;
                   anything else -> 409 (immutability).
    POST submit  : repeat with the same photo set -> the same receipt;
                   different set -> 409.
    PATCH intimation : updates intimation fields only - payload_hash untouched.

Writes take a row lock (SELECT ... FOR UPDATE) so a photo upload cannot land
in the middle of a submit's photo-set check (no-op on SQLite).
"""
from __future__ import annotations

import io
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, Form, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from PIL import Image, UnidentifiedImageError
from pydantic import ValidationError
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..audit import append_audit, latest_audit
from ..auth import full_officer_or_none
from ..clock_skew import parse_client_time, skew_ms
from ..config import settings
from ..db import get_db, insert_ignore
from ..jpeg_meta import MalformedJpeg, strip_jpeg_metadata
from ..domain import compute_72h_status, to_utc
from ..flood import evaluate_flood_signal
from ..hashing import payload_hash_from_model, sha256_hex, tokens_equal
from ..trust import (
    LOW_ENTROPY_FLAG,
    dhash_from_bytes,
    district_flag,
    is_low_entropy_hash,
    time_flag,
)
from ..models import (
    AuditAction,
    AuditActor,
    CaptureSource,
    Event,
    Photo,
    PhotoKind,
    Report,
    StorageCleanupQueue,
)
from ..ratelimit import rate_limit
from ..schemas import (
    PhotoUploadMeta,
    ReceiptOut,
    IntimationReceiptOut,
    ReportCreate,
    ReportIntimationIn,
    ReportSubmitIn,
    ReportSummary,
)
from ..storage import LocalDiskStorage, get_storage

router = APIRouter(prefix="/api/v1", tags=["reports"])

_ALLOWED_FORMATS = {"JPEG", "PNG", "WEBP"}
_CLOCK_SKEW_GRACE = timedelta(minutes=15)

# Cap decoded pixels *during* decode (decompression bomb guard), then apply
# the stricter policy check below.
Image.MAX_IMAGE_PIXELS = settings.max_image_pixels


# --------------------------------------------------------------- dependencies

def require_token(x_upload_token: str | None = Header(default=None)) -> str:
    """The token is generated on the device and sent in X-Upload-Token.
    Never in a URL: URLs leak into logs, referrers and history."""
    if not x_upload_token or len(x_upload_token) < 32:
        raise HTTPException(status_code=403, detail="Missing or invalid X-Upload-Token")
    return x_upload_token


def load_report(db: Session, report_id: str, token: str, for_update: bool = False) -> Report:
    """Shared gate for every write. Order: 404 -> 403 -> 410 (see module doc)."""
    stmt = select(Report).where(Report.id == report_id)
    if for_update:
        stmt = stmt.with_for_update()  # row lock; no-op on SQLite
    report = db.execute(stmt).scalar_one_or_none()
    if report is None:
        raise HTTPException(status_code=404, detail="Unknown report id")
    if not tokens_equal(report.upload_token_hash, token):
        raise HTTPException(status_code=403, detail="Invalid upload token")
    if report.deleted_at is not None:
        # 410 is terminal for the client: drop the local copy (spec section 4).
        raise HTTPException(status_code=410, detail="Report was deleted")
    return report


# ------------------------------------------------------------------- helpers

def _validate_image(data: bytes) -> str:
    """Real decode check (not just a content-type header) + pixel cap."""
    try:
        with Image.open(io.BytesIO(data)) as probe:
            fmt = probe.format
            probe.verify()  # cheap structural check
        with Image.open(io.BytesIO(data)) as img:
            img.load()  # force a full decode - verify() does not decode pixels
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        raise HTTPException(status_code=422, detail="File is not a decodable image")
    if fmt not in _ALLOWED_FORMATS:
        raise HTTPException(status_code=422, detail=f"Unsupported image format: {fmt}")
    return fmt


def _photo_extension(fmt: str) -> str:
    return {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp"}[fmt]


def _apply_clock_skew(report: Report, header: str | None, now: datetime) -> None:
    """Store the latest skew. A bad header leaves the column untouched."""
    skew = skew_ms(now, parse_client_time(header))
    if skew is not None:
        report.clock_skew_ms = skew


def _photo_retry(existing: Photo, incoming_sha: str) -> bool:
    """True when this upload is a retry of bytes we already accepted.

    After a lossless strip, ``server_sha256`` differs from ``client_sha256``.
    The retry matches the incoming hash to ``client_sha256`` (the bytes the
    phone still holds), not to the stored hash.
    """
    return existing.client_sha256 == incoming_sha or existing.server_sha256 == incoming_sha


def _receipt(db: Session, report: Report) -> dict:
    photo_count = len(
        db.scalars(select(Photo.id).where(Photo.report_id == report.id)).all()
    )
    # model_dump(mode="json"): datetimes become ISO strings (JSONResponse
    # cannot serialize raw datetime objects).
    return ReceiptOut(
        report_id=report.id,
        submitted_at=report.submitted_at,
        received_at=report.received_at,
        photo_count=photo_count,
        window_72h_status=compute_72h_status(
            report.claim_type,
            report.damage_observed_at,
            report.intimated_at,
            datetime.now(timezone.utc),
        ),
    ).model_dump(mode="json")


# -------------------------------------------------------------- PUT /reports

@router.put("/reports/{report_id}")
def upsert_report(
    report_id: UUID,
    body: ReportCreate,
    token: str = Depends(require_token),
    db: Session = Depends(get_db),
    _limit: None = Depends(rate_limit("write")),
    x_client_time: str | None = Header(default=None),
):
    """Idempotent create. A draft is frozen after its first upload attempt:
    the server accepts exactly one payload per id, forever (until deletion).
    """
    rid = str(report_id)
    new_hash = payload_hash_from_model(body)

    # Referential sanity: a report must belong to a known event (would
    # otherwise explode as a 500 IntegrityError on the FK at insert time).
    if db.get(Event, body.event_id) is None:
        raise HTTPException(status_code=422, detail="event_id does not exist")

    # Server-side sanity: a damage time in the future is not believable.
    now = datetime.now(timezone.utc)
    if body.damage_observed_at > now + _CLOCK_SKEW_GRACE:
        raise HTTPException(status_code=422, detail="damage_observed_at is in the future")

    values = {
        "id": rid,
        "upload_token_hash": sha256_hex(token.encode("utf-8")),
        "payload_hash": new_hash,
        "is_seed": False,
        "event_id": body.event_id,
        "farmer_name": body.farmer_name,
        "phone": body.phone,
        "district": body.district,
        "village": body.village,
        "survey_number": body.survey_number,
        "tenure": body.tenure.value,
        "crop_type": body.crop_type,
        "claim_type": body.claim_type.value,
        "insurance_application_no": body.insurance_application_no,
        "damage_observed_at": body.damage_observed_at,
        "damaged_area_acres": body.damaged_area_acres,
        "estimated_loss_pct": body.estimated_loss_pct,
        "filed_by_helper": body.filed_by_helper,
        "submitted_locale": body.submitted_locale,
        "consent_at": body.consent_at,
        "consent_version": body.consent_version,
        "received_at": now,
        "clock_skew_ms": skew_ms(now, parse_client_time(x_client_time)),
    }

    existing = db.get(Report, rid)
    if existing is not None:
        # Skew is not part of payload_hash. A retry seconds later stays 200
        # and records the latest clock, instead of 409.
        if (
            tokens_equal(existing.upload_token_hash, token)
            and existing.deleted_at is None
            and existing.payload_hash == new_hash
        ):
            _apply_clock_skew(existing, x_client_time, now)
            db.commit()
        return _conflict_order(existing, new_hash, token)

    # INSERT ... ON CONFLICT (id) DO NOTHING. Do NOT trust rowcount here:
    # psycopg3 reports -1 (unknown) for ON CONFLICT statements (Gate 0 found
    # this on real Postgres), so verify by reading the row back after commit.
    insert_ignore(db, Report, values)
    db.commit()
    row = db.get(Report, rid)
    if row is None:  # pragma: no cover - defensive
        raise HTTPException(status_code=500, detail="Insert did not persist")
    if row.payload_hash == new_hash and tokens_equal(row.upload_token_hash, token):
        _apply_clock_skew(row, x_client_time, now)
        # REPORT_CREATED audit: only when this request actually inserted the
        # row (we only reach the insert path when the row was absent above).
        # Re-select FOR UPDATE first so a truly concurrent identical create
        # serialises here instead of racing the seq counter; if the other
        # writer already appended, we skip (one create -> one audit entry).
        locked = db.execute(
            select(Report).where(Report.id == rid).with_for_update()
        ).scalar_one()
        if latest_audit(db, rid) is None:
            append_audit(db, locked, AuditActor.FARMER, AuditAction.REPORT_CREATED, {})
        db.commit()
        return JSONResponse(
            {"id": rid, "payload_hash": new_hash, "status": "created"},
            status_code=201,
        )
    return _conflict_order(row, new_hash, token)


def _conflict_order(existing: Report, new_hash: str, token: str):
    if not tokens_equal(existing.upload_token_hash, token):
        raise HTTPException(status_code=403, detail="Invalid upload token")
    if existing.deleted_at is not None:
        raise HTTPException(status_code=410, detail="Report was deleted")
    if existing.payload_hash != new_hash:
        # Frozen after first send: a changed payload can never replace it.
        raise HTTPException(status_code=409, detail="Report payload conflicts with the stored version")
    return JSONResponse(
        {"id": existing.id, "payload_hash": existing.payload_hash, "status": "unchanged"},
        status_code=200,
    )


# ----------------------------------------------------- PUT /reports/{}/photos

@router.put("/reports/{report_id}/photos/{photo_id}")
async def upload_photo(
    report_id: UUID,
    photo_id: UUID,
    file: UploadFile,
    kind: PhotoKind = Form(...),
    client_sha256: str = Form(...),
    capture_source: CaptureSource = Form(CaptureSource.UNKNOWN),
    captured_at: datetime | None = Form(None),
    gps_accuracy_m: float | None = Form(None),
    location_lat: float | None = Form(None),
    location_lon: float | None = Form(None),
    location_source: str | None = Form(None),
    location_fix_at: datetime | None = Form(None),
    token: str = Depends(require_token),
    db: Session = Depends(get_db),
    storage: LocalDiskStorage = Depends(get_storage),
    _limit: None = Depends(rate_limit("write")),
    x_client_time: str | None = Header(default=None),
):
    rid, pid = str(report_id), str(photo_id)
    report = load_report(db, rid, token, for_update=True)

    # Validate the companion form fields (lat/lon ranges, enum codes, hash
    # shape) before touching bytes - malformed metadata is a 422, not junk.
    try:
        meta = PhotoUploadMeta(
            kind=kind,
            client_sha256=client_sha256,
            capture_source=capture_source,
            captured_at=captured_at,
            gps_accuracy_m=gps_accuracy_m,
            location_lat=location_lat,
            location_lon=location_lon,
            location_source=location_source or None,
            location_fix_at=location_fix_at,
        )
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors())

    # 1. Byte limit first (cheapest check, avoids buffering junk).
    data = await file.read()
    if len(data) > settings.max_upload_bytes:
        raise HTTPException(status_code=413, detail="Photo exceeds the upload size limit")
    if len(data) == 0:
        raise HTTPException(status_code=422, detail="Empty upload")

    # 2. SHA-256 proves the bytes arrived unchanged. Compared BEFORE any
    #    metadata strip, so a strip can never look like corruption in transit.
    #    Mismatch is TRANSIENT (retry the upload).
    incoming_sha = sha256_hex(data)
    if meta.client_sha256.lower() != incoming_sha:
        return JSONResponse(
            status_code=422,
            content={"detail": "SHA-256 mismatch; retry upload", "code": "SHA256_MISMATCH"},
        )

    existing = db.get(Photo, pid)
    if existing is not None:
        if existing.report_id != rid:
            raise HTTPException(status_code=409, detail="Photo id belongs to another report")
        if _photo_retry(existing, incoming_sha):
            # Idempotent retry of a lost response - valid before AND after
            # submit. Matches client_sha256 even when a strip changed the
            # stored bytes (spec section 2.3 + stage 4).
            _apply_clock_skew(report, x_client_time, datetime.now(timezone.utc))
            db.commit()
            return JSONResponse(
                {"id": pid, "status": "unchanged", "server_sha256": existing.server_sha256},
                status_code=200,
            )
        if report.submitted_at is not None:
            return JSONResponse(
                status_code=409,
                content={"detail": "Report already submitted", "code": "REPORT_ALREADY_SUBMITTED"},
            )
        raise HTTPException(status_code=409, detail="Photo id already used with different content")

    # 3. Post-submit immutability: no NEW photos once submitted.
    if report.submitted_at is not None:
        return JSONResponse(
            status_code=409,
            content={"detail": "Report already submitted", "code": "REPORT_ALREADY_SUBMITTED"},
        )

    # 4. Lossless metadata strip for JPEG, then a real decode of the bytes
    #    we will store. Hash was already checked against the incoming bytes.
    stored = data
    stripped = False
    if data[:2] == b"\xff\xd8":
        try:
            stored, stripped = strip_jpeg_metadata(data)
        except MalformedJpeg:
            raise HTTPException(status_code=400, detail="Malformed or truncated JPEG")
    fmt = _validate_image(stored)
    stored_sha = sha256_hex(stored)

    # One photo per (report, kind): a second id for an occupied slot is 409.
    occupied = db.scalar(
        select(Photo).where(Photo.report_id == rid, Photo.kind == meta.kind.value)
    )
    if occupied is not None:
        raise HTTPException(status_code=409, detail=f"Photo slot {meta.kind.value} already filled")

    # SHA-256 lives in the storage key alongside the photo id (D2): a
    # conflicting upload or a rollback cleanup can never touch another
    # photo's file.
    storage_key = f"reports/{rid}/{pid}/{stored_sha}{_photo_extension(fmt)}"
    storage.save_photo_bytes(storage_key, stored)

    try:
        # Phase 5: server-side dHash + advisory trust flags computed from
        # facts we already hold (EXIF time from the client, claimed district,
        # photo GPS). Flags are stored for human review only - nothing here
        # can reject or score a report.
        trust_flags: dict = {}
        tflag = time_flag(meta.captured_at, report.damage_observed_at)
        if tflag is not None:
            trust_flags["time"] = tflag  # EXIF_MISSING is informational only
        trust_flags.update(
            district_flag(meta.location_lat, meta.location_lon, report.district)
        )
        photo_dhash = dhash_from_bytes(stored)
        # Phase 6: flat frames (popcount <= 2 or >= 62) would collide with
        # unrelated photos by construction - mark the photo informational
        # (non-countable) so duplicate matching can skip it both sides.
        if photo_dhash is not None and is_low_entropy_hash(photo_dhash):
            trust_flags[LOW_ENTROPY_FLAG] = True
        if stripped:
            trust_flags["metadata_stripped"] = True
        elif fmt != "JPEG" and (
            b"Exif" in stored or b"http://ns.adobe.com/xap/1.0/" in stored
        ):
            trust_flags["metadata_not_stripped"] = True
        _apply_clock_skew(report, x_client_time, datetime.now(timezone.utc))
        db.add(
            Photo(
                id=pid,
                report_id=rid,
                kind=meta.kind.value,
                storage_key=storage_key,
                location_lat=meta.location_lat,
                location_lon=meta.location_lon,
                gps_accuracy_m=meta.gps_accuracy_m,
                location_source=meta.location_source,
                location_fix_at=meta.location_fix_at,
                captured_at=meta.captured_at,
                capture_source=meta.capture_source.value,
                client_sha256=meta.client_sha256.lower(),
                server_sha256=stored_sha,
                dhash=photo_dhash,
                # Client-claimed EXIF instant; identical to captured_at today
                # (the client only ever fills captured_at from EXIF - it
                # never fabricates a device-clock value, D4).
                client_exif_captured_at=meta.captured_at,
                trust_flags=trust_flags,
            )
        )
        db.commit()
    except IntegrityError:
        # Concurrent upload filled UNIQUE(report_id, kind) or the primary key
        # between our check and our commit (spec: concurrent retries must not 500).
        db.rollback()
        storage.delete_photo_bytes(storage_key)  # do not orphan the file
        winner = db.get(Photo, pid)
        if winner is not None and winner.report_id == rid and _photo_retry(winner, incoming_sha):
            fresh = db.get(Report, rid)
            if fresh is not None:
                _apply_clock_skew(fresh, x_client_time, datetime.now(timezone.utc))
                db.commit()
            return JSONResponse(
                {"id": pid, "status": "unchanged", "server_sha256": winner.server_sha256},
                status_code=200,
            )
        raise HTTPException(status_code=409, detail=f"Photo slot {meta.kind.value} already filled")
    return JSONResponse(
        {"id": pid, "status": "created", "server_sha256": stored_sha},
        status_code=201,
    )


# --------------------------------------------------------- POST .../submit

@router.post("/reports/{report_id}/submit")
def submit_report(
    report_id: UUID,
    body: ReportSubmitIn,
    token: str = Depends(require_token),
    db: Session = Depends(get_db),
    _limit: None = Depends(rate_limit("write")),
    x_client_time: str | None = Header(default=None),
):
    """Freeze the photo set and issue the server receipt.

    Idempotent: repeating with the same photo_ids returns the exact same
    receipt (submitted_at is never rewritten). The photo set must match the
    stored set EXACTLY - missing ids and extra photos are both 409 so client
    and server agree on what was submitted.
    """
    rid = str(report_id)
    report = load_report(db, rid, token, for_update=True)

    requested = {str(p) for p in body.photo_ids}
    stored = set(db.scalars(select(Photo.id).where(Photo.report_id == rid)).all())

    if report.submitted_at is not None:
        if requested == stored:
            _apply_clock_skew(report, x_client_time, datetime.now(timezone.utc))
            db.commit()
            return JSONResponse(_receipt(db, report), status_code=200)
        return JSONResponse(
            status_code=409,
            content={
                "detail": "Submitted photo set differs from the request",
                "code": "SUBMIT_CONFLICT",
            },
        )

    missing = sorted(requested - stored)
    if missing:
        return JSONResponse(
            status_code=409,
            content={
                "detail": "Missing photos",
                "code": "MISSING_PHOTOS",
                "missing_photo_ids": missing,
            },
        )
    extra = sorted(stored - requested)
    if extra:
        return JSONResponse(
            status_code=409,
            content={
                "detail": "Unexpected extra photos on the report",
                "code": "PHOTO_SET_MISMATCH",
                "extra_photo_ids": extra,
            },
        )

    # Phase 5: flood signal for THIS report's own event - computed only on
    # the first submit (idempotent retries return above and never reach this
    # line, so historical receipts are never rewritten - fix P5-5.3).
    photo_points = [
        (lat, lon)
        for lat, lon in db.execute(
            select(Photo.location_lat, Photo.location_lon).where(Photo.report_id == rid)
        ).all()
    ]
    report.flood_signal = evaluate_flood_signal(db, report.event_id, photo_points)

    report.submitted_at = datetime.now(timezone.utc)
    _apply_clock_skew(report, x_client_time, report.submitted_at)
    append_audit(
        db,
        report,
        AuditActor.FARMER,
        AuditAction.REPORT_SUBMITTED,
        {"photo_count": len(requested)},
    )
    db.commit()
    return JSONResponse(_receipt(db, report), status_code=200)


# --------------------------------------------------- PATCH .../intimation

@router.patch("/reports/{report_id}/intimation")
def patch_intimation(
    report_id: UUID,
    body: ReportIntimationIn,
    token: str = Depends(require_token),
    db: Session = Depends(get_db),
    _limit: None = Depends(rate_limit("write")),
    x_client_time: str | None = Header(default=None),
):
    """Record the official intimation (helpline/insurer/bank docket).

    Intimation fields are NOT part of the creation payload: this can never
    change payload_hash, so it does not break an idempotent PUT retry.
    """
    rid = str(report_id)
    report = load_report(db, rid, token, for_update=True)

    now = datetime.now(timezone.utc)
    # Normalise: SQLite hands back naive datetimes for tz columns.
    if to_utc(body.intimated_at) < to_utc(report.damage_observed_at):
        raise HTTPException(
            status_code=422, detail="intimated_at is earlier than damage_observed_at"
        )
    if to_utc(body.intimated_at) > now + _CLOCK_SKEW_GRACE:
        raise HTTPException(status_code=422, detail="intimated_at is in the future")

    report.intimated_at = body.intimated_at
    report.docket_number = body.docket_number
    _apply_clock_skew(report, x_client_time, now)
    # Docket number is PII-adjacent: audit details stay empty (guardrail 5).
    append_audit(db, report, AuditActor.FARMER, AuditAction.INTIMATION_RECORDED, {})
    db.commit()

    return JSONResponse(
        IntimationReceiptOut(
            report_id=report.id,
            submitted_at=report.submitted_at,
            received_at=report.received_at,
            photo_count=len(
                db.scalars(select(Photo.id).where(Photo.report_id == report.id)).all()
            ),
            window_72h_status=compute_72h_status(
                report.claim_type,
                report.damage_observed_at,
                report.intimated_at,
                datetime.now(timezone.utc),
            ),
            intimated_at=report.intimated_at,
            docket_number=report.docket_number,
        ).model_dump(mode="json"),
        status_code=200,
    )


# --------------------------------------------- DELETE (phase-4B tombstone)

def redact_report_tx(db: Session, report_id: str, actor: AuditActor) -> tuple[bool, list[str]]:
    """Phase-4B tombstone in ONE transaction; the row is (re-)locked HERE
    with ``SELECT ... FOR UPDATE`` so callers may race each other safely
    (phase 6: the purge loop re-locks candidates and skips ones another
    actor already tombstoned - plan fix 3).

    Sets ``deleted_at``, nulls PII + ``payload_hash`` (``upload_token_hash``
    survives so the farmer's retry authenticates and then hits 410), deletes
    photo rows and appends ``REPORT_REDACTED`` - commit. Returns
    ``(redacted, storage_keys)``; when the report vanished or was
    tombstoned concurrently it returns ``(False, [])`` with the lock
    released and nothing written.
    """
    report = db.execute(
        select(Report).where(Report.id == str(report_id)).with_for_update()
    ).scalar_one_or_none()
    if report is None or report.deleted_at is not None:
        db.rollback()  # release the lock without touching anything
        return False, []
    report.deleted_at = datetime.now(timezone.utc)
    report.farmer_name = None
    report.phone = None
    report.village = None
    report.survey_number = None
    report.insurance_application_no = None
    report.docket_number = None
    report.payload_hash = None  # upload_token_hash deliberately survives
    storage_keys = list(
        db.scalars(select(Photo.storage_key).where(Photo.report_id == str(report_id))).all()
    )
    db.execute(delete(Photo).where(Photo.report_id == str(report_id)))
    append_audit(db, report, actor, AuditAction.REPORT_REDACTED, {})
    db.commit()
    return True, storage_keys


def delete_photos_after_commit(
    db: Session, storage, report_id: str, storage_keys: list[str]
) -> dict:
    """Post-commit file deletion (files are NOT transactional): each
    failure lands in ``storage_cleanup_queue`` with an explicit
    ``db.commit()`` so the work list outlives this request (D15).
    Shared by the tombstone route and the phase-6 purge.
    """
    failed: list[tuple[str, str]] = []
    for key in storage_keys:
        try:
            storage.delete_photo_bytes(key)
        except Exception as exc:  # noqa: BLE001 - queue anything that throws
            failed.append((key, str(exc)[:500]))
    if failed:
        for key, err in failed:
            db.add(StorageCleanupQueue(storage_key=key, report_id=str(report_id), last_error=err))
        db.commit()  # explicit: queue rows must outlive this request
    return {
        "photos_removed": len(storage_keys) - len(failed),
        "queued_for_cleanup": len(failed),
    }


def retry_storage_cleanup(db: Session, storage=None) -> dict:
    """Retry queued storage deletions left behind by a tombstone cleanup.

    Files are NOT transactional: the tombstone commit is durable before any
    byte is touched, so every file-delete failure lands in
    ``storage_cleanup_queue`` and is replayed here (cron consumer arrives
    in Phase 6). Explicit ``db.commit()`` - retried state must survive the
    caller's session (plan fix 5).
    """
    if storage is None:
        storage = get_storage()
    rows = list(
        db.scalars(
            select(StorageCleanupQueue).where(StorageCleanupQueue.done.is_(False))
        ).all()
    )
    deleted = failed = 0
    now = datetime.now(timezone.utc)
    for row in rows:
        try:
            storage.delete_photo_bytes(row.storage_key)
            row.done = True
            row.last_error = None
            deleted += 1
        except Exception as exc:  # noqa: BLE001 - any backend failure counts
            row.attempts = (row.attempts or 0) + 1
            row.last_error = str(exc)[:500]
            failed += 1
        row.updated_at = now
    db.commit()
    return {"processed": len(rows), "deleted": deleted, "failed": failed}


@router.delete("/reports/{report_id}")
def delete_report(
    report_id: UUID,
    db: Session = Depends(get_db),
    storage=Depends(get_storage),
    authorization: str | None = Header(default=None),
    x_upload_token: str | None = Header(default=None),
    _limit: None = Depends(rate_limit("write")),
):
    """Tombstone deletion (guardrail 4). Auth order IS the contract:

    * ``Authorization`` header present -> OFFICER JWT only (401 invalid,
      403 demo) with NO fallback to X-Upload-Token;
    * otherwise ``X-Upload-Token`` -> shared gate 404 -> 403 -> 410;
    * no credentials at all -> 403.

    Then ONE transaction under the parent row lock: set ``deleted_at``,
    null the PII + ``payload_hash`` (``upload_token_hash`` survives so the
    farmer's retry authenticates and then hits 410), delete photo rows and
    append ``REPORT_REDACTED`` - commit. Storage files are deleted only
    AFTER the commit; each failure is queued + explicitly committed.
    """
    rid = str(report_id)
    claims = full_officer_or_none(authorization)
    if claims is not None:
        actor = AuditActor.OFFICER
        report = db.execute(
            select(Report).where(Report.id == rid).with_for_update()
        ).scalar_one_or_none()
        if report is None:
            raise HTTPException(status_code=404, detail="Unknown report id")
        if report.deleted_at is not None:
            raise HTTPException(status_code=410, detail="Report was deleted")
    else:
        if not x_upload_token or len(x_upload_token) < 32:
            raise HTTPException(
                status_code=403, detail="Missing or invalid X-Upload-Token"
            )
        # Shared farmer gate: 404 -> 403 -> 410, row locked (load_report).
        report = load_report(db, rid, x_upload_token, for_update=True)
        actor = AuditActor.FARMER

    # ---- transaction 1: the tombstone itself (row locked, shared helper) ----
    redacted, storage_keys = redact_report_tx(db, rid, actor)
    if not redacted:
        # Concurrent tombstone landed between our gate and the lock.
        raise HTTPException(status_code=410, detail="Report was deleted")

    # ---- after commit: storage files (failures -> queue + explicit commit) ----
    stats = delete_photos_after_commit(db, storage, rid, storage_keys)

    return JSONResponse(
        {
            "id": rid,
            "status": "deleted",
            **stats,
        },
        status_code=200,
    )


# ------------------------------------------------------- GET /reports/summary

@router.get("/reports/summary", response_model=list[ReportSummary])
def report_summary(db: Session = Depends(get_db)):
    """DEMO ONLY public list - zero personal fields, ever.

    Drafts guardrail (spec section 4): only submitted, non-deleted reports.
    The window_72h_status is computed with server UTC.
    """
    if not settings.demo_mode:
        raise HTTPException(status_code=404, detail="Not available outside demo mode")

    rows = db.scalars(
        select(Report)
        .where(Report.deleted_at.is_(None), Report.submitted_at.is_not(None))
        .order_by(Report.received_at.desc())
        .limit(100)
    ).all()
    photo_counts: dict[str, int] = {}
    for pid_rid in db.execute(select(Photo.report_id)).all():
        photo_counts[pid_rid[0]] = photo_counts.get(pid_rid[0], 0) + 1

    return [
        ReportSummary(
            id=r.id,
            district=r.district,
            crop_type=r.crop_type,
            claim_type=r.claim_type,
            tenure=r.tenure,
            review_status=r.review_status,
            received_at=r.received_at,
            photo_count=photo_counts.get(r.id, 0),
            has_photo=photo_counts.get(r.id, 0) > 0,
            window_72h_status=compute_72h_status(
                r.claim_type,
                r.damage_observed_at,
                r.intimated_at,
                datetime.now(timezone.utc),
            ),
        )
        for r in rows
    ]
