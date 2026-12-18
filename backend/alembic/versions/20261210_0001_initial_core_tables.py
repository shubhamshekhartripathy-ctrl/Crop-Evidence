"""initial core tables: events, reports, photos

Revision ID: 20261210_0001
Revises:
Create Date: 2026-12-10

Phase 1 core. flood_layers / flood_zones (phase 5) and audit_events (phase 4)
arrive in later revisions. PostGIS is created NOW so the include_object hook
in env.py is exercised from day one.
"""
from __future__ import annotations

import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from app.constants import (  # noqa: E402
    SEED_EVENT_ID,
    SEED_EVENT_NAME,
    SEED_EVENT_REGION,
    SEED_EVENT_STARTS_AT,
)

revision: str = "20261210_0001"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _enum(name: str, values: list[str]) -> sa.Enum:
    # VARCHAR + CHECK: portable, readable, ALTER-friendly (see models.py).
    return sa.Enum(*values, name=name, native_enum=False, length=32, create_type=False)


def upgrade() -> None:
    # Idempotent; requires a role allowed to create extensions (Supabase: yes).
    # PostgreSQL only - SQLite (E2E / local) has no extensions (phase 6).
    if op.get_bind().dialect.name == "postgresql":
        op.execute("CREATE EXTENSION IF NOT EXISTS postgis")

    op.create_table(
        "events",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("region", sa.String(120), nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
    )

    op.create_table(
        "reports",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("upload_token_hash", sa.String(64), nullable=False),
        sa.Column("payload_hash", sa.String(64), nullable=False),
        sa.Column("is_seed", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("event_id", sa.String(36), sa.ForeignKey("events.id"), nullable=False),
        sa.Column("farmer_name", sa.String(120), nullable=False),
        sa.Column("phone", sa.String(20), nullable=False),
        sa.Column("district", sa.String(32), nullable=False),
        sa.Column("village", sa.String(120), nullable=False),
        sa.Column("survey_number", sa.String(60), nullable=True),
        sa.Column("tenure", _enum("tenure", ["OWNER", "TENANT", "SHARECROPPER"]), nullable=False),
        sa.Column("crop_type", sa.String(32), nullable=False),
        sa.Column(
            "claim_type",
            _enum("claim_type", ["INSURED_PMFBY", "UNINSURED_RELIEF"]),
            nullable=False,
        ),
        sa.Column("insurance_application_no", sa.String(60), nullable=True),
        sa.Column("damage_observed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("damaged_area_acres", sa.Float(), nullable=False),
        sa.Column("estimated_loss_pct", sa.Float(), nullable=False),
        sa.Column("filed_by_helper", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("intimated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("docket_number", sa.String(60), nullable=True),
        sa.Column("submitted_locale", sa.String(8), nullable=False),
        sa.Column("consent_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consent_version", sa.String(32), nullable=False),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("flood_signal", sa.String(24), nullable=True),
        sa.Column(
            "review_status",
            _enum("review_status", ["PENDING", "REVIEWED", "NEEDS_FOLLOWUP"]),
            nullable=False,
            server_default="PENDING",
        ),
    )
    op.create_index("ix_reports_review_status", "reports", ["review_status"])
    op.create_index("ix_reports_deleted_at", "reports", ["deleted_at"])

    op.create_table(
        "photos",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("report_id", sa.String(36), sa.ForeignKey("reports.id"), nullable=False),
        sa.Column("kind", _enum("photo_kind", ["WIDE", "CLOSEUP", "LANDMARK"]), nullable=False),
        sa.Column("storage_key", sa.String(255), nullable=False),
        sa.Column("location_lat", sa.Float(), nullable=True),
        sa.Column("location_lon", sa.Float(), nullable=True),
        sa.Column("gps_accuracy_m", sa.Float(), nullable=True),
        sa.Column("captured_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "capture_source",
            _enum("capture_source", ["CAMERA_BUTTON", "FILE_BUTTON", "UNKNOWN"]),
            nullable=False,
            server_default="UNKNOWN",
        ),
        sa.Column("client_exif_captured_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("client_sha256", sa.String(64), nullable=False),
        sa.Column("server_sha256", sa.String(64), nullable=False),
        sa.Column("phash", sa.String(64), nullable=True),
        sa.Column("trust_flags", sa.JSON().with_variant(sa.dialects.postgresql.JSONB(), "postgresql"), nullable=False),
        sa.UniqueConstraint("report_id", "kind", name="uq_photos_report_kind"),
    )
    op.create_index("ix_photos_report_id", "photos", ["report_id"])

    # Seeded synthetic Odisha scenario so offline draft creation has an event.
    # NOTE: op.execute() cannot bind named params (its 2nd arg is keyword-only
    # execution_options) - bind through the connection instead.
    op.get_bind().execute(
        sa.text(
            "INSERT INTO events (id, name, region, starts_at, is_active) "
            "VALUES (:id, :name, :region, :starts_at, TRUE)"
        ),
        {
            "id": SEED_EVENT_ID,
            "name": SEED_EVENT_NAME,
            "region": SEED_EVENT_REGION,
            "starts_at": datetime.fromisoformat(SEED_EVENT_STARTS_AT).astimezone(timezone.utc),
        },
    )


def downgrade() -> None:
    op.drop_table("photos")
    op.drop_table("reports")
    op.drop_table("events")
    # Do NOT drop the postgis extension: shared bookkeeping (spatial_ref_sys).
