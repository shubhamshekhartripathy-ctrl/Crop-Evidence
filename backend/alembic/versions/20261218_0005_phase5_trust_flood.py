"""phase 5: photos.dhash, flood_zones table, PG GiST index on geography.

Revision ID: 20261218_0005
Revises: 20261217_0004
Create Date: 2026-12-18

* ``photos.dhash`` String(16) nullable + ``ix_photos_dhash`` - server-side
  64-bit dHash (16 hex chars) for duplicate detection (Hamming <= 6).
* Drops the never-populated ``photos.phash`` placeholder (P5-1: one hash,
  one meaning - ``phash`` was reserved for phase 5 but the spec settled on
  dHash, so keeping both would invite confusion).
* ``flood_zones`` - event-bound MULTIPOLYGON layer. On PostgreSQL the column
  is ``geography(MULTIPOLYGON, 4326)`` (matches the model's GeoMultiPolygon
  decorator) with a plain-column GiST index for the 500 m ``ST_DWithin``
  band queries - spike F3: an expression index on ``(geom::geography)`` (F2)
  cannot live in the model (SQLite ``create_all`` rejects ``::``) and
  ``alembic check`` then flags the DB index as missing from the model; see
  DECISIONS D17.

Idempotent seed: the SAMPLE Odisha polygons are inserted by
``app/flood.py ensure_sample_zones`` at runtime (guarded by row count), NOT
here - at migration time the seed event row may not exist yet (it is created
lazily by GET /events/active), and duplicating that logic in a migration
would drift. ``alembic upgrade`` on a fresh DB therefore creates an empty
layer; tests insert their own zones through the same helper.
"""
import uuid
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from geoalchemy2.types import Geography

revision: str = "20261218_0005"
down_revision: Union[str, None] = "20261217_0004"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Frozen copy of app/flood.py SAMPLE_ZONES (see step 4 below).
_SAMPLE_ZONES = [
    (
        "SAMPLE DATA - Mahanadi delta (Cuttack-Paradeep)",
        '{"type":"MultiPolygon","coordinates":[[[[85.72,20.30],[86.10,20.24],'
        '[86.42,20.38],[86.36,20.62],[86.02,20.70],[85.78,20.56],[85.72,20.30]]]]}',
    ),
    (
        "SAMPLE DATA - Puri coastal belt",
        '{"type":"MultiPolygon","coordinates":[[[[85.68,19.72],[85.94,19.68],'
        '[86.14,19.86],[86.08,20.08],[85.82,20.10],[85.66,19.94],[85.68,19.72]]]]}',
    ),
    (
        "SAMPLE DATA - Kendrapara-Jagatsinghpur",
        '{"type":"MultiPolygon","coordinates":[[[[86.10,20.06],[86.46,20.02],'
        '[86.72,20.24],[86.62,20.52],[86.30,20.60],[86.08,20.36],[86.10,20.06]]]]}',
    ),
    (
        "SAMPLE DATA - Balasore estuary",
        '{"type":"MultiPolygon","coordinates":[[[[86.72,21.22],[87.06,21.16],'
        '[87.22,21.40],[87.10,21.66],[86.84,21.70],[86.68,21.46],[86.72,21.22]]]]}',
    ),
    (
        "SAMPLE DATA - Brahmani delta (Dhenkanal coastward)",
        '{"type":"MultiPolygon","coordinates":[[[[85.90,20.66],[86.24,20.60],'
        '[86.44,20.78],[86.30,21.00],[86.02,21.02],[85.86,20.84],[85.90,20.66]]]]}',
    ),
]


def upgrade() -> None:
    # 1) dHash column + index; drop the unused phash placeholder (P5-1).
    op.add_column("photos", sa.Column("dhash", sa.String(length=16), nullable=True))
    op.create_index("ix_photos_dhash", "photos", ["dhash"], unique=False)
    op.drop_column("photos", "phash")

    # 2) flood_zones. Inline unnamed FK (matches 0001/0003 style so
    #    `alembic check` never sees an FK-name divergence).
    op.create_table(
        "flood_zones",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("event_id", sa.String(length=36), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("is_sample", sa.Boolean(), nullable=False),
        sa.Column(
            "geom",
            # SQLite (phase 6 E2E): plain TEXT - no PostGIS types there; the
            # runtime GeoMultiPolygon decorator reads/writes GeoJSON.
            Geography(
                geometry_type="MULTIPOLYGON", srid=4326, spatial_index=False
            ).with_variant(sa.Text(), "sqlite"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["event_id"], ["events.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.Index("ix_flood_zones_event_id", "event_id"),
    )

    # 3) GiST index on the geography column - PLAIN column index (F3),
    #    declared identically in the model so `alembic check` stays green.
    #    (F2 - expression index on (geom::geography) - was executed first and
    #    blocked: models cannot portably declare expression indexes, so
    #    autogenerate always reported the DB index as "missing from model".
    #    Full spike trail in DECISIONS D17.)
    op.create_index(
        "ix_flood_zones_geom_geography",
        "flood_zones",
        ["geom"],
        postgresql_using="gist",
    )

    # 4) Idempotent SAMPLE seed (guarded: seed event must exist - it is
    #    inserted by 0001 - and the layer must be empty). The polygons
    #    are a FROZEN copy of app/flood.py SAMPLE_ZONES: migrations must
    #    never import app code (it keeps evolving, the migration must
    #    not). Runtime `ensure_sample_zones` covers create_all databases
    #    (the SQLite test suite) and re-seeds nothing here after first
    #    run. Coordinates: GeoJSON [lon, lat].
    conn = op.get_bind()
    # PostGIS functions only - SQLite databases get their SAMPLE zones from
    # the runtime ensure_sample_zones path (create_all / E2E startup seed).
    has_event = conn.execute(
        sa.text("SELECT 1 FROM events WHERE id = '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b'")
    ).first()
    zone_count = conn.execute(sa.text("SELECT count(*) FROM flood_zones")).scalar()
    if conn.dialect.name == "postgresql" and has_event and not zone_count:
        for name, geojson in _SAMPLE_ZONES:
            conn.execute(
                sa.text(
                    "INSERT INTO flood_zones "
                    "(id, event_id, name, source, is_sample, geom) VALUES "
                    "(:id, '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b', :name, "
                    "'SAMPLE_DATA', true, ST_GeomFromGeoJSON(:g)::geography)"
                ),
                {
                    "id": str(uuid.uuid4()),
                    "name": name,
                    "g": geojson,
                },
            )


def downgrade() -> None:
    op.drop_index(
        "ix_flood_zones_geom_geography",
        table_name="flood_zones",
        if_exists=True,
    )
    op.drop_table("flood_zones")
    op.drop_index("ix_photos_dhash", table_name="photos", if_exists=True)
    op.drop_column("photos", "dhash")
    # Restore the placeholder exactly as 0004 left it (round-trip parity).
    op.add_column("photos", sa.Column("phash", sa.String(length=64), nullable=True))
