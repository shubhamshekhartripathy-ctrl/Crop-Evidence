"""phase2 reliability: docket_number 64 chars, summary index

Revision ID: 20261210_0002
Revises: 20261210_0001
Create Date: 2026-12-10

The spec fixes docket_number at String(64); phase 1 shipped String(60).
Column exists, so this is an ALTER (0002 runs only for real gaps - the
submitted_at/intimated_at/deleted_at/captured_at columns all existed already).
The index matches the summary query filter (submitted_at IS NOT NULL).
"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "20261210_0002"
down_revision: Union[str, None] = "20261210_0001"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.alter_column(
        "reports",
        "docket_number",
        type_=sa.String(64),
        existing_nullable=True,
        existing_type=sa.String(60),
    )
    op.create_index("ix_reports_submitted_at", "reports", ["submitted_at"])


def downgrade() -> None:
    op.drop_index("ix_reports_submitted_at", table_name="reports")
    op.alter_column(
        "reports",
        "docket_number",
        type_=sa.String(60),
        existing_nullable=True,
        existing_type=sa.String(64),
    )
