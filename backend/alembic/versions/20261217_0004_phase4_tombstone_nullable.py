"""phase 4B: relax NOT NULL on the columns the tombstone nulls.

Revision ID: 20261217_0004
Revises: 20261216_0003
Create Date: 2026-12-17

The phase-4 tombstone (DELETE /api/v1/reports/{id}) nulls farmer_name,
phone, village, survey_number, insurance_application_no, docket_number and
payload_hash under the parent row lock. survey/insurance/docket were
already nullable since 0001; these four columns were NOT NULL and would
make the redaction UPDATE fail on Postgres.

``upload_token_hash`` is DELIBERATELY left NOT NULL: the farmer's retry
must pass the token check first and then hit 410 - nulling the credential
check would turn every retry into 403 and hide the deletion.

downgrade() re-imposes NOT NULL and therefore fails if tombstoned rows
(NULLs) already exist - restoring NOT NULL on redacted data is
intentionally impossible.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261217_0004"
down_revision: Union[str, None] = "20261216_0003"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_TOMBSTONE_COLUMNS = (
    ("payload_hash", sa.String(64)),
    ("farmer_name", sa.String(120)),
    ("phone", sa.String(20)),
    ("village", sa.String(120)),
)


def upgrade() -> None:
    # batch_alter_table: SQLite cannot ALTER COLUMN (phase 6 E2E runs
    # alembic on SQLite); on PostgreSQL these are the same plain ALTERs.
    with op.batch_alter_table("reports") as batch_op:
        for name, type_ in _TOMBSTONE_COLUMNS:
            batch_op.alter_column(name, existing_type=type_, nullable=True)


def downgrade() -> None:
    with op.batch_alter_table("reports") as batch_op:
        for name, type_ in reversed(_TOMBSTONE_COLUMNS):
            batch_op.alter_column(name, existing_type=type_, nullable=False)
