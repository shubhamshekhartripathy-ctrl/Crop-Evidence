"""stage 4 field readiness: device GPS source, fix time, clock skew.

Revision ID: 20261223_0006
Revises: 20261218_0005
Create Date: 2026-12-23

Nullable columns only. No backfill. ``clock_skew_ms`` is BIGINT: a phone
whose clock reset to 1970 is tens of billions of milliseconds, which
overflows a 32-bit INTEGER and would crash the PUT with a Postgres DataError.

``location_source`` is validated in the API (device | exif | none), not with
a CHECK constraint, so SQLite ``create_all`` and Alembic stay in lockstep
without a dialect-specific constraint name.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261223_0006"
down_revision: Union[str, None] = "20261218_0005"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "photos",
        sa.Column("location_source", sa.String(length=8), nullable=True),
    )
    op.add_column(
        "photos",
        sa.Column("location_fix_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "reports",
        sa.Column("clock_skew_ms", sa.BigInteger(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("reports", "clock_skew_ms")
    op.drop_column("photos", "location_fix_at")
    op.drop_column("photos", "location_source")
