"""phase4 officer: audit_events (hash chain) + storage_cleanup_queue

Revision ID: 20261216_0003
Revises: 20261210_0002
Create Date: 2026-12-16

Two new tables only - ``reports`` is untouched (tombstoning nulls columns
that already exist). ``audit_events.report_id`` is a PLAIN foreign key on
purpose: no ON DELETE cascade, because audit history must outlive the
redacted report row (report rows are never deleted anyway - tombstone only).

``seq`` + UNIQUE(report_id, seq) give the chain a deterministic total order
under the parent row lock - verify_audit_chain replays ORDER BY seq, never
timestamps (same-ms writes with random UUIDv4 ids would reorder otherwise).
"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "20261216_0003"
down_revision: Union[str, None] = "20261210_0002"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _enum(name: str, values: list[str]) -> sa.Enum:
    # Same helper style as 0001: VARCHAR(32) + CHECK, portable to SQLite.
    return sa.Enum(*values, name=name, native_enum=False, length=32, create_type=False)


def upgrade() -> None:
    op.create_table(
        "audit_events",
        sa.Column("id", sa.String(length=36), nullable=False),
        # Plain unnamed FK (same style as 0001) so metadata and DDL agree.
        sa.Column("report_id", sa.String(36), sa.ForeignKey("reports.id"), nullable=False),
        sa.Column("actor", _enum("actor", ["FARMER", "OFFICER", "SYSTEM"]), nullable=False),
        sa.Column(
            "action",
            _enum(
                "action",
                [
                    "REPORT_CREATED",
                    "REPORT_SUBMITTED",
                    "INTIMATION_RECORDED",
                    "STATUS_UPDATED",
                    "REPORT_REDACTED",
                ],
            ),
            nullable=False,
        ),
        sa.Column(
            "details",
            sa.JSON().with_variant(postgresql.JSONB(), "postgresql"),
            nullable=False,
        ),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("prev_hash", sa.String(length=64), nullable=False),
        sa.Column("hash", sa.String(length=64), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("report_id", "seq", name="uq_audit_events_report_seq"),
    )
    op.create_index("ix_audit_events_report_id", "audit_events", ["report_id"])

    op.create_table(
        "storage_cleanup_queue",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("storage_key", sa.String(length=255), nullable=False),
        sa.Column("report_id", sa.String(length=36), nullable=True),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("last_error", sa.String(length=500), nullable=True),
        sa.Column("done", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_storage_cleanup_queue_storage_key",
        "storage_cleanup_queue",
        ["storage_key"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_storage_cleanup_queue_storage_key", table_name="storage_cleanup_queue"
    )
    op.drop_table("storage_cleanup_queue")
    op.drop_index("ix_audit_events_report_id", table_name="audit_events")
    op.drop_table("audit_events")
