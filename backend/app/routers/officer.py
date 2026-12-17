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
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..audit import append_audit, verify_audit_chain
from ..auth import require_full_officer, require_officer
from ..db import get_db
from ..domain import compute_72h_status
from ..models import AuditAction, AuditActor, AuditEvent, Photo, Report, ReviewStatus
from ..ratelimit import rate_limit
from ..schemas import (
    AuditEventOut,
    OfficerPhotoOut,
    OfficerReportDetailOut,
    OfficerReportListItem,
    OfficerReportListOut,
    StatusPatchIn,
    StatusPatchOut,
)
from ..storage import get_storage

router = APIRouter(prefix="/api/v1", tags=["officer"])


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


def _list_item(
    report: Report,
    claims: dict,
    photo_count: int,
    coords: dict[str, tuple[float, float]],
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
    return OfficerReportListOut(
        items=[
            _list_item(r, claims, counts.get(r.id, 0), coords) for r in rows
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
    header = [
        "report_id", "farmer_name", "phone", "district", "village",
        "survey_number", "tenure", "crop_type", "claim_type",
        "insurance_application_no", "damage_observed_at", "damaged_area_acres",
        "estimated_loss_pct", "filed_by_helper", "submitted_locale",
        "submitted_at", "received_at", "intimated_at", "docket_number",
        "review_status", "window_72h_status", "photo_count",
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

    item = _list_item(report, claims, counts.get(report.id, 0), coords)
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
