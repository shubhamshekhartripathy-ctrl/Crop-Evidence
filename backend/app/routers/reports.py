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
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db, insert_ignore
from ..domain import compute_72h_status, to_utc
from ..hashing import payload_hash_from_model, sha256_hex, tokens_equal
from ..models import CaptureSource, Event, Photo, PhotoKind, Report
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
    }

    existing = db.get(Report, rid)
    if existing is not None:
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
    token: str = Depends(require_token),
    db: Session = Depends(get_db),
    storage: LocalDiskStorage = Depends(get_storage),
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
        )
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors())

    # 1. Byte limit first (cheapest check, avoids buffering junk).
    data = await file.read()
    if len(data) > settings.max_upload_bytes:
        raise HTTPException(status_code=413, detail="Photo exceeds the upload size limit")
    if len(data) == 0:
        raise HTTPException(status_code=422, detail="Empty upload")

    # 2. SHA-256 proves the bytes arrived unchanged. Mismatch is TRANSIENT
    #    (retry the upload) - the code field lets the client retry instead of
    #    parking it next to permanent validation 422s.
    server_sha = sha256_hex(data)
    if meta.client_sha256.lower() != server_sha:
        return JSONResponse(
            status_code=422,
            content={"detail": "SHA-256 mismatch; retry upload", "code": "SHA256_MISMATCH"},
        )

    existing = db.get(Photo, pid)
    if existing is not None:
        if existing.report_id != rid:
            raise HTTPException(status_code=409, detail="Photo id belongs to another report")
        if existing.server_sha256 == server_sha:
            # Idempotent retry of a lost response - valid before AND after
            # submit (spec section 2.3).
            return JSONResponse(
                {"id": pid, "status": "unchanged", "server_sha256": server_sha},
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

    # 4. Real image decode + format check.
    fmt = _validate_image(data)

    # One photo per (report, kind): a second id for an occupied slot is 409.
    occupied = db.scalar(
        select(Photo).where(Photo.report_id == rid, Photo.kind == meta.kind.value)
    )
    if occupied is not None:
        raise HTTPException(status_code=409, detail=f"Photo slot {meta.kind.value} already filled")

    # SHA-256 lives in the storage key alongside the photo id (D2): a
    # conflicting upload or a rollback cleanup can never touch another
    # photo's file.
    storage_key = f"reports/{rid}/{pid}/{server_sha}{_photo_extension(fmt)}"
    storage.save(storage_key, data)

    try:
        db.add(
            Photo(
                id=pid,
                report_id=rid,
                kind=meta.kind.value,
                storage_key=storage_key,
                location_lat=meta.location_lat,
                location_lon=meta.location_lon,
                gps_accuracy_m=meta.gps_accuracy_m,
                captured_at=meta.captured_at,
                capture_source=meta.capture_source.value,
                client_sha256=meta.client_sha256.lower(),
                server_sha256=server_sha,
                trust_flags={},  # phase 5 populates trust signals
            )
        )
        db.commit()
    except IntegrityError:
        # Concurrent upload filled UNIQUE(report_id, kind) between our check
        # and our commit (spec: concurrent retries must not 500).
        db.rollback()
        storage.delete(storage_key)  # do not orphan the file
        raise HTTPException(status_code=409, detail=f"Photo slot {meta.kind.value} already filled")
    return JSONResponse(
        {"id": pid, "status": "created", "server_sha256": server_sha},
        status_code=201,
    )


# --------------------------------------------------------- POST .../submit

@router.post("/reports/{report_id}/submit")
def submit_report(
    report_id: UUID,
    body: ReportSubmitIn,
    token: str = Depends(require_token),
    db: Session = Depends(get_db),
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

    report.submitted_at = datetime.now(timezone.utc)
    db.commit()
    return JSONResponse(_receipt(db, report), status_code=200)


# --------------------------------------------------- PATCH .../intimation

@router.patch("/reports/{report_id}/intimation")
def patch_intimation(
    report_id: UUID,
    body: ReportIntimationIn,
    token: str = Depends(require_token),
    db: Session = Depends(get_db),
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
