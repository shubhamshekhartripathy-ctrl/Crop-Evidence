"""Officer dashboard API (Phase 4A).

Routes (registration order matters - FastAPI matches first):
    GET   /reports               paginated list + filters (auth)
    GET   /reports/{id}          detail with signed photo URLs (auth)
    PATCH /reports/{id}/status   review workflow (auth, rate-limited)

The parent ``reports.router`` is included FIRST in main.py, so
``GET /reports/summary`` (demo, zero-PII) keeps winning over the
``{report_id}`` pattern here.

Privacy rules (server-side only - the UI renders whatever we return):
    * list: phone ALWAYS masked; farmer_name masked for DEMO_OFFICER non-seed
    * detail: OFFICER full; DEMO_OFFICER non-seed masks farmer_name, phone,
      docket_number AND insurance_application_no (is_seed rows stay full -
      they are synthetic demo data)
    * 410 after auth for every write on a tombstoned report (guardrail 4)
"""
from __future__ import annotations

import csv
import io
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from ..audit import append_audit, verify_audit_chain
from ..auth import require_full_officer, require_officer
from ..config import settings
from ..db import get_db
from ..domain import compute_72h_status
from ..flood import events_with_non_sample_zones
from ..models import AuditAction, AuditActor, AuditEvent, Photo, Report, ReviewStatus
from ..ratelimit import rate_limit
from ..schemas import (
    AuditEventOut,
    DuplicateMatchOut,
    OfficerPhotoOut,
    OfficerReportDetailOut,
    OfficerReportListItem,
    OfficerReportListOut,
    StatusPatchIn,
    StatusPatchOut,
    TrustInfoOut,
)
from ..storage import get_storage
from ..trust import (
    haversine_km,
    is_countable_flag,
    is_low_entropy_hash,
    hamming_hex,
)

router = APIRouter(prefix="/api/v1", tags=["officer"])

# dHash Hamming distance at or below which two photos count as duplicates
# (6 of 64 bits: same photo through mild recompression/re-encode).
DUPLICATE_MAX_HAMMING = 6
# Cross-photo GPS distance (km) above which a report gets the advisory flag.
CROSS_PHOTO_FLAG_KM = 2.0
# Cap the side-by-side list so one report cannot flood the detail view.
DUPLICATE_TOP_N = 5


# ------------------------------------------------------------------ masking

def mask_phone(value: str) -> str:
    """Keep the last 4 digits (enough to recognise, not enough to dial)."""
    if not value:
        return "••••••"
    return "••••••" + value[-4:]


def mask_name(value: str) -> str:
    """First character + bullets, e.g. 'Ramesh Kumar' -> 'R•••'."""
    if not value:
        return "•••"
    return value[0] + "•••"


def mask_reference(value: str | None) -> str | None:
    """Docket / insurance application numbers: fully obscured."""
    if value is None:
        return None
    return "••••••"


def _is_demo(claims: dict) -> bool:
    return claims.get("role") == "DEMO_OFFICER"


# ------------------------------------------------------------------ helpers

_KIND_ORDER = {"WIDE": 0, "CLOSEUP": 1, "LANDMARK": 2}


def _photo_maps(db: Session, report_ids: list[str]) -> tuple[dict[str, int], dict[str, tuple[float, float]]]:
    """One query each for counts and first-with-GPS coords (no N+1)."""
    counts: dict[str, int] = {}
    coords: dict[str, tuple[float, float]] = {}
    if not report_ids:
        return counts, coords
    for rid, cnt in db.execute(
        select(Photo.report_id, func.count())
        .where(Photo.report_id.in_(report_ids))
        .group_by(Photo.report_id)
    ):
        counts[rid] = cnt
    seen: set[str] = set()
    for rid, lat, lon in db.execute(
        select(Photo.report_id, Photo.location_lat, Photo.location_lon)
        .where(Photo.report_id.in_(report_ids), Photo.location_lat.is_not(None))
        .order_by(Photo.report_id)
    ):
        if rid not in seen and lat is not None and lon is not None:
            seen.add(rid)
            coords[rid] = (lat, lon)
    return counts, coords


def _trust_counts(db: Session, report_ids: list[str]) -> dict[str, int]:
    """Per-report count of photos with countable trust flags (one query).

    EXIF_MISSING never counts (budget Androids / WhatsApp strip EXIF as a
    matter of course); time/district concerns do. Duplicate and cross-photo
    signals are detail-only - they need the full photo set to evaluate.
    """
    out: dict[str, int] = {}
    if not report_ids:
        return out
    for rid, flags in db.execute(
        select(Photo.report_id, Photo.trust_flags).where(Photo.report_id.in_(report_ids))
    ):
        if is_countable_flag(flags):
            out[rid] = out.get(rid, 0) + 1
    return out


def _duplicate_matches(
    db: Session,
    report: Report,
    photos: list[Photo],
    storage,
    demo: bool,
) -> list[DuplicateMatchOut]:
    """Near-identical photos (dHash Hamming <= 6) on OTHER non-deleted
    reports, closest first, top 5. Tombstoned reports never surface (their
    photos were deleted with the tombstone anyway - belt and braces).
    DEMO_OFFICER sees report_id=None + masked=True (P5-6).
    Low-entropy (flat-frame) hashes are skipped on BOTH sides (phase 6):
    blank/black frames would otherwise cross-flag unrelated farmers.
    """
    own = [p for p in photos if p.dhash and not is_low_entropy_hash(p.dhash)]
    if not own:
        return []
    candidates = db.execute(
        text(
            "SELECT p.id, p.report_id, p.dhash, p.kind, p.captured_at, "
            "       p.storage_key, p.location_lat, p.location_lon "
            "FROM photos p JOIN reports r ON r.id = p.report_id "
            "WHERE p.dhash IS NOT NULL AND p.report_id != :rid "
            "  AND r.deleted_at IS NULL"
        ),
        {"rid": report.id},
    ).all()
    candidates = [row for row in candidates if not is_low_entropy_hash(row.dhash)]
    matches: list[DuplicateMatchOut] = []
    for p in own:
        for row in candidates:
            distance = hamming_hex(p.dhash, row.dhash)
            if distance > DUPLICATE_MAX_HAMMING:
                continue
            dist_km: float | None = None
            if (
                p.location_lat is not None
                and p.location_lon is not None
                and row.location_lat is not None
                and row.location_lon is not None
            ):
                dist_km = round(
                    haversine_km(
                        p.location_lat, p.location_lon, row.location_lat, row.location_lon
                    ),
                    2,
                )
            matches.append(
                DuplicateMatchOut(
                    report_id=None if demo else row.report_id,
                    masked=demo,
                    photo_id=row.id,
                    kind=row.kind,
                    hamming=distance,
                    distance_km=dist_km,
                    thumb_url=storage.create_signed_url(row.storage_key, expires_in=300),
                    captured_at=row.captured_at,
                )
            )
    matches.sort(
        key=lambda m: (
            m.distance_km is None,
            m.distance_km if m.distance_km is not None else 0.0,
            m.hamming,
        )
    )
    return matches[:DUPLICATE_TOP_N]


def _cross_photo_distance(photos: list[Photo]) -> float | None:
    """Max pairwise Haversine distance (km) across GPS-carrying photos."""
    pts = [
        (p.location_lat, p.location_lon)
        for p in photos
        if p.location_lat is not None and p.location_lon is not None
    ]
    best: float | None = None
    for i in range(len(pts)):
        for j in range(i + 1, len(pts)):
            d = haversine_km(pts[i][0], pts[i][1], pts[j][0], pts[j][1])
            if best is None or d > best:
                best = d
    return round(best, 2) if best is not None else None


def _visible_flood_signal(report: Report, real_events: set[str]) -> str | None:
    """Hide a sample-derived verdict when the live layer is not synthetic.

    DEMO_MODE on: the stored signal (including SAMPLE DATA) is shown.
    DEMO_MODE off and the event has a non-sample zone: the stored signal.
    DEMO_MODE off and only sample zones exist: null. The row is not rewritten.
    """
    if settings.demo_mode or report.event_id in real_events:
        return report.flood_signal
    return None


def _list_item(
    report: Report,
    claims: dict,
    photo_count: int,
    coords: dict[str, tuple[float, float]],
    trust_flag_count: int = 0,
    real_events: set[str] | None = None,
) -> OfficerReportListItem:
    demo = _is_demo(claims)
    name = mask_name(report.farmer_name) if demo and not report.is_seed else report.farmer_name
    # List phones: OFFICER always masked (guardrail); DEMO masked unless the
    # row is synthetic seed data (allowed to show full details).
    phone = report.phone if (demo and report.is_seed) else mask_phone(report.phone)
    lat, lon = coords.get(report.id, (None, None))
    return OfficerReportListItem(
        id=report.id,
        farmer_name=name,
        phone=phone,
        district=report.district,
        crop_type=report.crop_type,
        claim_type=report.claim_type,
        tenure=report.tenure,
        review_status=report.review_status,
        submitted_locale=report.submitted_locale,
        submitted_at=report.submitted_at,
        received_at=report.received_at,
        photo_count=photo_count,
        has_photo=photo_count > 0,
        window_72h_status=compute_72h_status(
            report.claim_type,
            report.damage_observed_at,
            report.intimated_at,
            datetime.now(timezone.utc),
        ),
        is_seed=report.is_seed,
        map_lat=lat,
        map_lon=lon,
        trust_flag_count=trust_flag_count,
        flood_signal=_visible_flood_signal(report, real_events or set()),
    )


# ------------------------------------------------------------------- routes

def _report_conds(
    district: str | None,
    crop_type: str | None,
    claim_type: str | None,
    review_status: ReviewStatus | None,
    include_incomplete: bool,
) -> list:
    """Shared filter set for the list AND the CSV export.

    Submitted + non-deleted by default; ``include_incomplete=true`` adds
    drafts (still never tombstoned rows - guardrail 6).
    """
    conds = [Report.deleted_at.is_(None)]
    if not include_incomplete:
        conds.append(Report.submitted_at.is_not(None))
    if district:
        conds.append(Report.district == district)
    if crop_type:
        conds.append(Report.crop_type == crop_type)
    if claim_type:
        conds.append(Report.claim_type == claim_type)
    if review_status is not None:
        conds.append(Report.review_status == review_status.value)
    return conds


@router.get("/reports", response_model=OfficerReportListOut)
def list_reports(
    district: str | None = None,
    crop_type: str | None = None,
    claim_type: str | None = None,
    review_status: ReviewStatus | None = None,
    include_incomplete: bool = Query(False),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    claims: dict = Depends(require_officer),
    db: Session = Depends(get_db),
):
    """Paginated rows for the dashboard (see ``_report_conds``)."""
    conds = _report_conds(
        district, crop_type, claim_type, review_status, include_incomplete
    )

    total = db.scalar(select(func.count()).select_from(Report).where(*conds)) or 0
    rows = list(
        db.execute(
            select(Report)
            .where(*conds)
            .order_by(Report.received_at.desc(), Report.id.asc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        .scalars()
        .all()
    )
    counts, coords = _photo_maps(db, [r.id for r in rows])
    trust_counts = _trust_counts(db, [r.id for r in rows])
    real_events = events_with_non_sample_zones(db, [r.event_id for r in rows])
    return OfficerReportListOut(
        items=[
            _list_item(
                r, claims, counts.get(r.id, 0), coords, trust_counts.get(r.id, 0), real_events
            )
            for r in rows
        ],
        total=total,
        page=page,
        page_size=page_size,
    )


# --------------------------------------------------------- GET export.csv

_CSV_TRIGGER_CHARS = ("=", "+", "-", "@", "\t", "\r")


def _csv_safe(value: object) -> str:
    """CSV injection guard (guardrail 8) - runs BEFORE csv.writer quoting.

    A cell whose first character, or first non-space character, is a formula
    trigger (``= + - @ TAB CR``) gets a leading apostrophe so Excel/Sheets
    treat it as text. Applied to EVERY cell: user-entered or not, the cost
    is nil and the rule stays greppable in one place.
    """
    s = "" if value is None else str(value)
    if s[:1] in _CSV_TRIGGER_CHARS or s.lstrip()[:1] in ("=", "+", "-", "@"):
        return "'" + s
    return s


@router.get("/reports/export.csv")
def export_reports_csv(
    district: str | None = None,
    crop_type: str | None = None,
    claim_type: str | None = None,
    review_status: ReviewStatus | None = None,
    include_incomplete: bool = Query(False),
    claims: dict = Depends(require_full_officer),
    db: Session = Depends(get_db),
):
    """Full-PII CSV - OFFICER only (demo -> 403, bad/missing JWT -> 401).

    Registered ABOVE ``GET /reports/{report_id}``: FastAPI matches in
    registration order, and the UUID param would otherwise swallow
    "export.csv" as a 422 (decision 8). In-memory StringIO is right for a
    filtered officer export; StreamingResponse is the documented scale-up.
    """
    conds = _report_conds(
        district, crop_type, claim_type, review_status, include_incomplete
    )
    rows = list(
        db.execute(
            select(Report)
            .where(*conds)
            .order_by(Report.received_at.desc(), Report.id.asc())
        )
        .scalars()
        .all()
    )
    counts, _ = _photo_maps(db, [r.id for r in rows])
    real_events = events_with_non_sample_zones(db, [r.event_id for r in rows])
    header = [
        "report_id", "farmer_name", "phone", "district", "village",
        "survey_number", "tenure", "crop_type", "claim_type",
        "insurance_application_no", "damage_observed_at", "damaged_area_acres",
        "estimated_loss_pct", "filed_by_helper", "submitted_locale",
        "submitted_at", "received_at", "intimated_at", "docket_number",
        "review_status", "window_72h_status", "photo_count", "flood_signal",
    ]
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(header)
    for r in rows:
        writer.writerow(
            [
                _csv_safe(v)
                for v in (
                    r.id,
                    r.farmer_name,
                    r.phone,
                    r.district,
                    r.village,
                    r.survey_number,
                    r.tenure,
                    r.crop_type,
                    r.claim_type,
                    r.insurance_application_no,
                    r.damage_observed_at,
                    r.damaged_area_acres,
                    r.estimated_loss_pct,
                    r.filed_by_helper,
                    r.submitted_locale,
                    r.submitted_at,
                    r.received_at,
                    r.intimated_at,
                    r.docket_number,
                    r.review_status,
                    compute_72h_status(
                        r.claim_type,
                        r.damage_observed_at,
                        r.intimated_at,
                        datetime.now(timezone.utc),
                    ),
                    counts.get(r.id, 0),
                    _visible_flood_signal(r, real_events),
                )
            ]
        )
    return Response(
        content=buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="crop-reports.csv"'},
    )


@router.get("/reports/{report_id}", response_model=OfficerReportDetailOut)
def get_report(
    report_id: UUID,
    claims: dict = Depends(require_officer),
    db: Session = Depends(get_db),
    storage=Depends(get_storage),
):
    report = db.get(Report, str(report_id))
    if report is None:
        raise HTTPException(status_code=404, detail="Unknown report id")
    if report.deleted_at is not None:
        # Reads of a tombstone answer 410 too - nothing left to show (4B).
        raise HTTPException(status_code=410, detail="Report was deleted")

    demo = _is_demo(claims)
    mask = demo and not report.is_seed

    photos = list(
        db.execute(select(Photo).where(Photo.report_id == report.id)).scalars().all()
    )
    photos.sort(key=lambda p: _KIND_ORDER.get(p.kind, 99))
    counts, coords = _photo_maps(db, [report.id])
    trust_counts = _trust_counts(db, [report.id])

    real_events = events_with_non_sample_zones(db, [report.event_id])
    item = _list_item(
        report,
        claims,
        counts.get(report.id, 0),
        coords,
        trust_counts.get(report.id, 0),
        real_events,
    )
    # Detail overrides the list masking: OFFICER sees full name+phone; DEMO
    # sees them only for synthetic seed rows (guardrail 3).
    if not demo or report.is_seed:
        item.farmer_name = report.farmer_name
        item.phone = report.phone
    # Audit timeline for the detail view: last 50 events, chronological.
    # verify_audit_chain replays the whole chain (ORDER BY seq) - the flag
    # in the response is what the UI badge renders.
    events = list(
        db.execute(
            select(AuditEvent)
            .where(AuditEvent.report_id == report.id)
            .order_by(AuditEvent.seq.desc())
            .limit(50)
        )
        .scalars()
        .all()
    )
    events.reverse()
    chain_valid = verify_audit_chain(db, report.id)

    # Phase 5: advisory trust signals - facts for human review only. No
    # score, no auto-rejection; the UI pairs every flag with legitimate
    # reasons it may fire (EXIF stripping, travel, GPS drift, SAR limits).
    cross_km = _cross_photo_distance(photos)
    trust = TrustInfoOut(
        cross_photo_distance_km=cross_km,
        cross_photo_flag=cross_km is not None and cross_km > CROSS_PHOTO_FLAG_KM,
        duplicates=_duplicate_matches(db, report, photos, storage, demo),
    )

    return OfficerReportDetailOut(
        **item.model_dump(),
        # Only the four fields in the masking decision are obscured for demo:
        # farmer_name + phone (above), insurance_application_no + docket below.
        village=report.village,
        survey_number=report.survey_number,
        insurance_application_no=(
            mask_reference(report.insurance_application_no)
            if mask
            else report.insurance_application_no
        ),
        damage_observed_at=report.damage_observed_at,
        damaged_area_acres=report.damaged_area_acres,
        estimated_loss_pct=report.estimated_loss_pct,
        filed_by_helper=report.filed_by_helper,
        consent_version=report.consent_version,
        consent_at=report.consent_at,
        intimated_at=report.intimated_at,
        docket_number=mask_reference(report.docket_number) if mask else report.docket_number,
        photos=[
            OfficerPhotoOut(
                id=p.id,
                kind=p.kind,
                capture_source=p.capture_source,
                captured_at=p.captured_at,
                client_sha256=p.client_sha256,
                server_sha256=p.server_sha256,
                location_lat=p.location_lat,
                location_lon=p.location_lon,
                url=storage.create_signed_url(p.storage_key, expires_in=300),
                trust_flags=p.trust_flags or {},
            )
            for p in photos
        ],
        audit_events=[
            AuditEventOut(
                seq=e.seq,
                actor=str(getattr(e.actor, "value", e.actor)),
                action=str(getattr(e.action, "value", e.action)),
                details=e.details or {},
                created_at=e.created_at,
                prev_hash=e.prev_hash,
                hash=e.hash,
            )
            for e in events
        ],
        audit_chain_valid=chain_valid,
        clock_skew_ms=report.clock_skew_ms,
        trust=trust,
    )


@router.patch("/reports/{report_id}/status", response_model=StatusPatchOut)
def patch_status(
    report_id: UUID,
    body: StatusPatchIn,
    claims: dict = Depends(require_officer),
    db: Session = Depends(get_db),
    _limit: None = Depends(rate_limit("write")),
):
    """Review workflow. Order: auth (401/403) -> 404 -> 410, then update.
    DEMO_OFFICER may update status (spec restriction list is delete/CSV/PII
    only) - reviewers need to try the workflow on synthetic data."""
    rid = str(report_id)
    report = db.execute(
        select(Report).where(Report.id == rid).with_for_update()
    ).scalar_one_or_none()
    if report is None:
        raise HTTPException(status_code=404, detail="Unknown report id")
    if report.deleted_at is not None:
        raise HTTPException(status_code=410, detail="Report was deleted")

    previous = report.review_status
    report.review_status = body.review_status.value
    append_audit(
        db,
        report,
        AuditActor.OFFICER,
        AuditAction.STATUS_UPDATED,
        {"review_status": report.review_status, "previous_status": previous},
    )
    db.commit()
    return StatusPatchOut(id=rid, review_status=report.review_status)
