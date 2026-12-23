"""SQLAlchemy models. Uppercase codes for all category columns.

Design notes
------------
* Category enums are stored as VARCHAR + CHECK (``native_enum=False``), not
  PostgreSQL enum types: readable in psql, easy to ALTER later, portable to
  SQLite for fast unit tests.
* ``trust_flags`` is JSONB on Postgres and plain JSON on SQLite via
  ``JSON().with_variant(...)`` - same idea: prod gets the spec's JSONB.
* Timezone-aware datetimes everywhere; app always writes UTC.
* photo.location is stored as two floats (lat/lon) + accuracy meters.
  The spec says ``location?`` without a type; plain floats keep phase 1
  portable and are enough for the phase-5 flood check. See README flags.
"""
from __future__ import annotations

import enum
from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Enum as SAEnum,
    Float,
    ForeignKey,
    Index,
    BigInteger,
    Integer,
    String,
    Text,
    TypeDecorator,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.engine import Dialect
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


# ------------------------------------------------------- phase 5: geometry


class GeoMultiPolygon(TypeDecorator):
    """Flood-zone geometry: PostGIS ``geography(MULTIPOLYGON, 4326)`` on
    PostgreSQL, plain TEXT (GeoJSON) on SQLite.

    Why a TypeDecorator instead of geoalchemy2's ``Geometry`` directly:
    geoalchemy2 registers global ``Table after_create`` hooks that call the
    SpatiaLite function ``RecoverGeometryColumn`` for every ``Geometry``
    column on ANY SQLite dialect - plain SQLite has no such function, so
    ``Base.metadata.create_all`` (the test suite) would crash. The decorator
    presents ``Text`` to SQLite (hooks check ``isinstance`` /
    ``load_dialect_impl`` and skip it) and the real geography type to
    PostgreSQL, so alembic's type reflection still matches the model.

    Column choice (spike outcome, DECISIONS D17): ``geography`` (F3), not
    ``geometry`` + a ``(geom::geography)`` expression index (F2). F2 was
    executed first and blocked by ``alembic check``: the expression index
    exists only in the migration (SQLAlchemy models cannot portably declare
    expression indexes - SQLite ``create_all`` rejects ``::``), so
    autogenerate flags it as an index the model is missing. A plain-column
    GiST index on ``geography`` lives in BOTH model and migration, gives
    identical ``ST_DWithin``/``ST_Intersects`` semantics, and keeps
    ``alembic check`` clean. The column is never read or written through
    the ORM: all zone SQL lives in ``app/flood.py`` (raw, dialect-branched).
    """

    impl = Text
    cache_ok = True

    def load_dialect_impl(self, dialect: Dialect):
        if dialect.name == "postgresql":
            from geoalchemy2 import Geography

            return dialect.type_descriptor(
                Geography("MULTIPOLYGON", srid=4326, spatial_index=False)
            )
        return dialect.type_descriptor(Text())


# ---------------------------------------------------------------- categories

class Tenure(str, enum.Enum):
    OWNER = "OWNER"
    TENANT = "TENANT"
    SHARECROPPER = "SHARECROPPER"


class ClaimType(str, enum.Enum):
    INSURED_PMFBY = "INSURED_PMFBY"
    UNINSURED_RELIEF = "UNINSURED_RELIEF"


class ReviewStatus(str, enum.Enum):
    PENDING = "PENDING"
    REVIEWED = "REVIEWED"
    NEEDS_FOLLOWUP = "NEEDS_FOLLOWUP"


class PhotoKind(str, enum.Enum):
    WIDE = "WIDE"
    CLOSEUP = "CLOSEUP"
    LANDMARK = "LANDMARK"


class CaptureSource(str, enum.Enum):
    CAMERA_BUTTON = "CAMERA_BUTTON"
    FILE_BUTTON = "FILE_BUTTON"
    UNKNOWN = "UNKNOWN"


class AuditActor(str, enum.Enum):  # used from phase 4 (audit_events)
    FARMER = "FARMER"
    OFFICER = "OFFICER"
    SYSTEM = "SYSTEM"


class AuditAction(str, enum.Enum):
    REPORT_CREATED = "REPORT_CREATED"
    REPORT_SUBMITTED = "REPORT_SUBMITTED"
    INTIMATION_RECORDED = "INTIMATION_RECORDED"
    STATUS_UPDATED = "STATUS_UPDATED"
    REPORT_REDACTED = "REPORT_REDACTED"  # phase 4B tombstone


def enum_col(cls, length: int = 32) -> SAEnum:
    return SAEnum(
        cls,
        native_enum=False,
        length=length,
        values_callable=lambda e: [m.value for m in e],
        validate_strings=True,
    )


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _uuid() -> str:
    return str(uuid4())


# -------------------------------------------------------------------- tables

class Event(Base):
    __tablename__ = "events"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(200))
    region: Mapped[str] = mapped_column(String(120))
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


class Report(Base):
    __tablename__ = "reports"
    # Indexes must be declared here AND in the migration - alembic check
    # enforces the parity (Gate 0 found this drift the hard way).
    __table_args__ = (
        Index("ix_reports_review_status", "review_status"),
        Index("ix_reports_deleted_at", "deleted_at"),
        Index("ix_reports_submitted_at", "submitted_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)  # client UUID
    upload_token_hash: Mapped[str] = mapped_column(String(64))  # survives tombstone
    # payload_hash/farmer_name/phone/village are nulled by the phase-4B
    # tombstone (migration 0004 drops their NOT NULL); upload_token_hash
    # deliberately stays NOT NULL so a farmer retry authenticates -> 410.
    payload_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    is_seed: Mapped[bool] = mapped_column(Boolean, default=False)

    event_id: Mapped[str] = mapped_column(ForeignKey("events.id"))

    farmer_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(20), nullable=True)
    district: Mapped[str] = mapped_column(String(32))  # kept: non-PII, not redacted
    village: Mapped[str | None] = mapped_column(String(120), nullable=True)
    survey_number: Mapped[str | None] = mapped_column(String(60), nullable=True)
    tenure: Mapped[str] = mapped_column(enum_col(Tenure))
    crop_type: Mapped[str] = mapped_column(String(32))
    claim_type: Mapped[str] = mapped_column(enum_col(ClaimType))
    insurance_application_no: Mapped[str | None] = mapped_column(String(60), nullable=True)
    damage_observed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    damaged_area_acres: Mapped[float] = mapped_column(Float)
    estimated_loss_pct: Mapped[float] = mapped_column(Float)
    filed_by_helper: Mapped[bool] = mapped_column(Boolean, default=False)

    # Intimation fields are NOT part of the creation payload (PATCH later).
    intimated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    docket_number: Mapped[str | None] = mapped_column(String(64), nullable=True)

    submitted_locale: Mapped[str] = mapped_column(String(8))
    consent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    consent_version: Mapped[str] = mapped_column(String(32))

    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    flood_signal: Mapped[str | None] = mapped_column(String(24), nullable=True)  # null until submit
    # Stage 4: server UTC minus X-Client-Time, milliseconds. BIGINT so a
    # reset clock (1970/2020) cannot overflow a 32-bit INTEGER. Not part of
    # payload_hash.
    clock_skew_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    review_status: Mapped[str] = mapped_column(enum_col(ReviewStatus), default=ReviewStatus.PENDING.value)


class Photo(Base):
    __tablename__ = "photos"
    __table_args__ = (
        UniqueConstraint("report_id", "kind", name="uq_photos_report_kind"),
        Index("ix_photos_report_id", "report_id"),
        Index("ix_photos_dhash", "dhash"),  # phase 5 duplicate detection
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)  # client UUID
    report_id: Mapped[str] = mapped_column(ForeignKey("reports.id"))
    kind: Mapped[str] = mapped_column(enum_col(PhotoKind))
    storage_key: Mapped[str] = mapped_column(String(255))

    location_lat: Mapped[float | None] = mapped_column(Float, nullable=True)
    location_lon: Mapped[float | None] = mapped_column(Float, nullable=True)
    gps_accuracy_m: Mapped[float | None] = mapped_column(Float, nullable=True)
    # Stage 4: device | exif | none. Nullable for rows written before the column.
    location_source: Mapped[str | None] = mapped_column(String(8), nullable=True)
    location_fix_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    captured_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    capture_source: Mapped[str] = mapped_column(
        enum_col(CaptureSource), default=CaptureSource.UNKNOWN.value
    )
    client_exif_captured_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    client_sha256: Mapped[str] = mapped_column(String(64))
    server_sha256: Mapped[str] = mapped_column(String(64))
    # Phase 5: 16-hex dHash (64-bit, Pillow) computed server-side at upload;
    # nullable because undecodable uploads can never produce one. Replaces the
    # never-populated `phash` placeholder (dropped in migration 0005, P5-1).
    dhash: Mapped[str | None] = mapped_column(String(16), nullable=True)

    trust_flags: Mapped[dict] = mapped_column(
        JSON().with_variant(JSONB(), "postgresql"), default=dict
    )


class AuditEvent(Base):
    """Hash-chained audit trail - ZERO PII in details (see audit.py).

    ``seq`` is a per-report 1..N counter assigned under the parent row lock:
    ordering must never depend on timestamps (same-ms writes + random UUIDv4
    ids would otherwise reorder the chain and fail verify_audit_chain).
    ``report_id`` FK is deliberately non-cascading: tombstoning keeps the
    audit history; report rows themselves are never deleted.
    """

    __tablename__ = "audit_events"
    __table_args__ = (
        UniqueConstraint("report_id", "seq", name="uq_audit_events_report_seq"),
        Index("ix_audit_events_report_id", "report_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    report_id: Mapped[str] = mapped_column(ForeignKey("reports.id"))
    actor: Mapped[str] = mapped_column(enum_col(AuditActor))
    action: Mapped[str] = mapped_column(enum_col(AuditAction))
    details: Mapped[dict] = mapped_column(
        JSON().with_variant(JSONB(), "postgresql"), default=dict
    )
    seq: Mapped[int] = mapped_column(Integer)  # 1-based per report
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    prev_hash: Mapped[str] = mapped_column(String(64))  # "GENESIS" for seq 1
    hash: Mapped[str] = mapped_column(String(64))


class StorageCleanupQueue(Base):
    """Best-effort retry list for storage files we failed to delete (4B)."""

    __tablename__ = "storage_cleanup_queue"
    __table_args__ = (Index("ix_storage_cleanup_queue_storage_key", "storage_key"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    storage_key: Mapped[str] = mapped_column(String(255))
    report_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    last_error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    done: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class FloodZone(Base):
    """Flood extent polygon bound to an event (phase 5).

    ``geom`` is PostGIS ``Geometry(MULTIPOLYGON, 4326)`` on PostgreSQL and a
    GeoJSON TEXT column on SQLite (see GeoMultiPolygon). Sample layers carry
    ``source="SAMPLE_DATA"`` + ``is_sample=True``; a future Sentinel-1 import
    writes ``source="SENTINEL1"`` + ``is_sample=False`` through the same
    shape. Never accessed via the ORM - all SQL is in app/flood.py.
    """

    __tablename__ = "flood_zones"
    # Inline unnamed FK (no name) - matches migrations 0001/0003 style so
    # `alembic check` never flags an FK-name divergence. The GiST index is a
    # PLAIN column index (F3) declared here AND in migration 0005 - parity
    # is what keeps `alembic check` green (see GeoMultiPolygon docstring).
    __table_args__ = (
        Index("ix_flood_zones_event_id", "event_id"),
        Index("ix_flood_zones_geom_geography", "geom", postgresql_using="gist"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    event_id: Mapped[str] = mapped_column(ForeignKey("events.id"))
    name: Mapped[str] = mapped_column(String(120))
    source: Mapped[str] = mapped_column(String(32))  # SAMPLE_DATA | SENTINEL1 | ...
    is_sample: Mapped[bool] = mapped_column(Boolean, default=True)
    geom = mapped_column(GeoMultiPolygon(), nullable=False)
