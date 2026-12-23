"""Pydantic schemas.

ReportCreate is the *creation model*: everything the farmer's first send
contains. Intimation fields (intimated_at, docket_number) are deliberately
absent - they arrive later via PATCH /intimation and must not change
payload_hash (spec section 5).
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .constants import CROP_TYPES, ODISHA_DISTRICTS, SUPPORTED_LOCALES
from .models import CaptureSource, ClaimType, PhotoKind, ReviewStatus, Tenure


def _as_utc(value) -> datetime:
    """Normalise every datetime to UTC (spec: 'UTC times').

    Naive datetimes are assumed to be UTC - documented client contract:
    always send ISO-8601 with an explicit offset (new Date().toISOString()).
    """
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


class ReportCreate(BaseModel):
    # extra="forbid": the payload_hash must cover EXACTLY what was validated.
    model_config = ConfigDict(extra="forbid")

    event_id: str = Field(min_length=36, max_length=36)
    farmer_name: str = Field(min_length=1, max_length=120)
    phone: str = Field(pattern=r"^\+?[0-9]{10,13}$")
    district: str
    village: str = Field(min_length=1, max_length=120)
    survey_number: str | None = Field(default=None, max_length=60)
    tenure: Tenure
    crop_type: str
    claim_type: ClaimType
    insurance_application_no: str | None = Field(default=None, max_length=60)
    damage_observed_at: datetime
    damaged_area_acres: float = Field(gt=0, le=10000)
    estimated_loss_pct: float = Field(ge=0, le=100)
    filed_by_helper: bool
    submitted_locale: str
    consent_at: datetime
    consent_version: str = Field(min_length=1, max_length=32)

    @field_validator("damage_observed_at", "consent_at")
    @classmethod
    def _utc(cls, v) -> datetime:
        return _as_utc(v)

    @field_validator("district")
    @classmethod
    def _district_code(cls, v: str) -> str:
        v = v.strip().upper()
        if v not in ODISHA_DISTRICTS:
            raise ValueError("district must be one of the Odisha district codes")
        return v

    @field_validator("crop_type")
    @classmethod
    def _crop_code(cls, v: str) -> str:
        v = v.strip().upper()
        if v not in CROP_TYPES:
            raise ValueError("crop_type must be a known crop code")
        return v

    @field_validator("submitted_locale")
    @classmethod
    def _locale(cls, v: str) -> str:
        v = v.strip().lower()
        if v not in SUPPORTED_LOCALES:
            raise ValueError("submitted_locale must be en, hi or or")
        return v


class PhotoUploadMeta(BaseModel):
    """Form fields accompanying the photo binary; validated in the route
    so bad coordinates/kinds become 422s instead of silent junk rows."""
    model_config = ConfigDict(extra="forbid")

    kind: PhotoKind
    client_sha256: str = Field(pattern=r"^[0-9a-fA-F]{64}$")
    capture_source: CaptureSource = CaptureSource.UNKNOWN
    captured_at: datetime | None = None
    gps_accuracy_m: float | None = Field(default=None, ge=0)
    location_lat: float | None = Field(default=None, ge=-90, le=90)
    location_lon: float | None = Field(default=None, ge=-180, le=180)
    # Stage 4. Omitted by older clients; invalid values are 422.
    location_source: Literal["device", "exif", "none"] | None = None
    location_fix_at: datetime | None = None

    @field_validator("captured_at", "location_fix_at")
    @classmethod
    def _utc(cls, v) -> datetime | None:
        return _as_utc(v) if v is not None else v

    @model_validator(mode="after")
    def _reject_null_island(self):
        """Android sometimes writes GPS (0, 0). That is not a fix."""
        lat, lon = self.location_lat, self.location_lon
        if (
            lat is not None
            and lon is not None
            and abs(lat) < 1e-6
            and abs(lon) < 1e-6
        ):
            self.location_lat = None
            self.location_lon = None
            if self.location_source == "exif":
                self.location_source = "none"
        return self


class ReportSummary(BaseModel):
    """Public demo list item: NO personal fields (phase 1 rule)."""
    model_config = ConfigDict(extra="forbid")

    id: str
    district: str
    crop_type: str
    claim_type: str
    tenure: str
    review_status: str
    received_at: datetime
    photo_count: int
    has_photo: bool
    window_72h_status: str

    @field_validator("received_at")
    @classmethod
    def _utc(cls, v):
        return _as_utc(v)


class ReportSubmitIn(BaseModel):
    """POST /reports/{id}/submit - the exact frozen photo set."""
    model_config = ConfigDict(extra="forbid")

    photo_ids: list[str] = Field(min_length=1)

    @field_validator("photo_ids")
    @classmethod
    def _unique(cls, v: list[str]) -> list[str]:
        if len(set(v)) != len(v):
            raise ValueError("photo_ids must not contain duplicates")
        return v


class ReportIntimationIn(BaseModel):
    """PATCH /reports/{id}/intimation - NOT part of the creation payload."""
    model_config = ConfigDict(extra="forbid")

    intimated_at: datetime
    docket_number: str = Field(min_length=1, max_length=64)

    @field_validator("intimated_at")
    @classmethod
    def _utc(cls, v) -> datetime:
        return _as_utc(v)

    @field_validator("docket_number")
    @classmethod
    def _trim(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("docket_number must not be blank")
        return v


class ReceiptOut(BaseModel):
    """Server receipt. Identity fields are immutable after submit; the
    window_72h_status is recomputed live (it can change with an intimation).

    Datetimes are normalised to UTC-aware so serialisation is deterministic
    across DB round-trips (SQLite hands back naive datetimes)."""
    report_id: str
    submitted_at: datetime | None
    received_at: datetime
    photo_count: int
    window_72h_status: str

    @field_validator("submitted_at", "received_at")
    @classmethod
    def _utc(cls, v):
        return _as_utc(v) if v is not None else v


class IntimationReceiptOut(ReceiptOut):
    intimated_at: datetime
    docket_number: str

    @field_validator("intimated_at")
    @classmethod
    def _utc2(cls, v):
        return _as_utc(v)


class EventOut(BaseModel):
    id: str
    name: str
    region: str
    starts_at: datetime
    is_active: bool


class ActiveEventsOut(BaseModel):
    events: list[EventOut]
    flood: dict  # GeoJSON FeatureCollection + source metadata (empty stub in phase 1)


class HealthOut(BaseModel):
    status: str
    db: str
    demo_mode: bool
    version: str


# ------------------------------------------------------------ phase 4: auth

class LoginIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class TokenOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    access_token: str
    token_type: str = "bearer"
    role: str
    expires_in: int


# --------------------------------------------------- phase 4: officer views

class OfficerPhotoOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    kind: str
    capture_source: str
    captured_at: datetime | None = None
    client_sha256: str
    server_sha256: str
    location_lat: float | None = None
    location_lon: float | None = None
    url: str  # short-lived signed URL (local HMAC or Supabase)
    # Phase 5: advisory trust flags stored at upload ({} when clean).
    # Facts for human review only - never a score, never auto-rejection.
    trust_flags: dict = {}

    @field_validator("captured_at")
    @classmethod
    def _utc_captured(cls, v):
        return _as_utc(v) if v is not None else v


class DuplicateMatchOut(BaseModel):
    """A near-identical photo (dHash Hamming <= 6) on ANOTHER report (5).

    DEMO_OFFICER gets ``report_id=None, masked=True``: the match still
    proves duplication for inspection without revealing that another
    farmer's report exists (P5-6).
    """

    model_config = ConfigDict(extra="forbid")

    report_id: str | None = None
    masked: bool = False
    photo_id: str
    kind: str
    hamming: int
    distance_km: float | None = None
    thumb_url: str  # signed URL for the side-by-side comparison card
    captured_at: datetime | None = None

    @field_validator("captured_at")
    @classmethod
    def _utc_dup(cls, v):
        return _as_utc(v) if v is not None else v


class TrustInfoOut(BaseModel):
    """Detail-view trust block: advisory signals for human review only."""

    model_config = ConfigDict(extra="forbid")

    cross_photo_distance_km: float | None = None
    cross_photo_flag: bool = False  # any two GPS photos > 2 km apart
    duplicates: list[DuplicateMatchOut] = []


class OfficerReportListItem(BaseModel):
    """List row. Phones are ALWAYS masked here; farmer_name masking depends
    on role + is_seed (server-side, see routers/officer.py)."""

    model_config = ConfigDict(extra="forbid")

    id: str
    farmer_name: str
    phone: str
    district: str
    crop_type: str
    claim_type: str
    tenure: str
    review_status: str
    submitted_locale: str
    submitted_at: datetime | None = None
    received_at: datetime
    photo_count: int
    has_photo: bool
    window_72h_status: str
    is_seed: bool
    map_lat: float | None = None  # photo GPS if any (else null -> client centroid)
    map_lon: float | None = None
    # Phase 5: count of photos with countable trust flags (time/district).
    # EXIF_MISSING is informational and never counted (budget phones strip it).
    trust_flag_count: int = 0
    # Stage 4: masked to null when DEMO_MODE is off and the event has no
    # non-sample flood zone. Stored rows are not rewritten.
    flood_signal: str | None = None

    @field_validator("submitted_at", "received_at")
    @classmethod
    def _utc_list(cls, v):
        return _as_utc(v) if v is not None else v


class OfficerReportListOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[OfficerReportListItem]
    total: int
    page: int
    page_size: int


class AuditEventOut(BaseModel):
    """One hash-chained audit row as rendered on the officer timeline.

    ``details`` is PII-free by construction (append_audit + grep test);
    exposing ``prev_hash``/``hash`` lets the UI show chain linkage without
    re-deriving anything client-side.
    """

    model_config = ConfigDict(extra="forbid")

    seq: int
    actor: str
    action: str
    details: dict
    created_at: datetime
    prev_hash: str
    hash: str

    @field_validator("created_at")
    @classmethod
    def _utc_event(cls, v):
        return _as_utc(v)


class OfficerReportDetailOut(OfficerReportListItem):
    """Detail = list fields + full record. Masking decisions for DEMO_OFFICER
    (farmer_name, phone, docket_number, insurance_application_no on non-seed
    reports) are applied by the route BEFORE construction."""

    model_config = ConfigDict(extra="forbid")

    village: str
    survey_number: str | None = None
    insurance_application_no: str | None = None
    damage_observed_at: datetime
    damaged_area_acres: float
    estimated_loss_pct: float
    filed_by_helper: bool
    consent_version: str
    consent_at: datetime
    intimated_at: datetime | None = None
    docket_number: str | None = None
    photos: list[OfficerPhotoOut]
    # Phase 4B: timeline + chain-integrity flag for the detail view.
    audit_events: list[AuditEventOut] = []
    audit_chain_valid: bool = True
    # Phase 5: flood signal (computed at first submit, event-scoped) and the
    # advisory trust block (duplicates + cross-photo distance).
    flood_signal: str | None = None
    # Stage 4: advisory only. Absent/unparseable X-Client-Time leaves this null.
    clock_skew_ms: int | None = None
    trust: TrustInfoOut = TrustInfoOut()

    @field_validator("damage_observed_at", "consent_at")
    @classmethod
    def _utc_detail(cls, v):
        return _as_utc(v)


class StatusPatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    review_status: ReviewStatus


class StatusPatchOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    review_status: str
