"""Flood layer: zone storage, GeoJSON serving, signal evaluation (phase 5).

Two backends, one behaviour:
* PostgreSQL - raw SQL only: ``ST_GeomFromGeoJSON(...)::geography`` inserts,
  ``ST_AsGeoJSON`` reads, and geography predicates (``ST_Intersects`` /
  ``ST_DWithin``) for the signal. The column IS geography (spike F3), so
  predicates bind directly and the plain-column GiST index (migration 0005)
  serves the 500 m band query; EXPLAIN proof lives in REPORT.md.
* SQLite (tests) - GeoJSON TEXT column + pure-Python ray casting and a
  local equirectangular distance (metres) - identical fixtures produce
  identical signals on both dialects (test_phase5_flood parity).

The model's ``geom`` is never touched through the ORM.

Signal semantics (spec, evaluated at first submit, scoped to the report's
own event):

    NO_FLOOD_LAYER   the event has no zones at all (checked FIRST: layer
                     absence must not masquerade as "no GPS")
    NO_GPS           layer exists but no photo carries GPS
    INSIDE_FLOOD_ZONE / NEAR_FLOOD_ZONE (<=500 m) / OUTSIDE_FLOOD_ZONE
                     per photo, then any-inside > any-near > outside

OUTSIDE_FLOOD_ZONE must never count against a farmer: SAR backscatter
misses shallow, receded and canopy-masked water (officer UI says so).
"""
from __future__ import annotations

import json
import math
from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from .models import FloodZone

# 500 m "near zone" band (spec).
NEAR_RADIUS_M = 500.0

# ------------------------------------------------------------------ samples

# Rough, deliberately coarse multipolygons over the Kharif-2026 Odisha
# flood-prone belt. These are SAMPLE DATA (is_sample=True, source=
# "SAMPLE_DATA") - hand-drawn approximations, NOT observed extents. A real
# Sentinel-1 import writes through the same table with source="SENTINEL1".
# Coordinates are GeoJSON order: [lon, lat].
SAMPLE_ZONES: list[tuple[str, str]] = [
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


# ----------------------------------------------------------------- storage


def _pg(db: Session) -> bool:
    return db.get_bind().dialect.name == "postgresql"


def insert_zone(
    db: Session,
    *,
    event_id: str,
    name: str,
    geojson: str,
    source: str = "SAMPLE_DATA",
    is_sample: bool = True,
    zone_id: str | None = None,
) -> str:
    """Insert one zone (flush only - caller owns the transaction).

    PostgreSQL: geometry via ``ST_GeomFromGeoJSON``; SQLite: GeoJSON text.
    """
    zid = zone_id or str(uuid4())
    if _pg(db):
        db.execute(
            text(
                "INSERT INTO flood_zones (id, event_id, name, source, is_sample, geom) "
                "VALUES (:id, :event_id, :name, :source, :is_sample, "
                "ST_GeomFromGeoJSON(:g)::geography)"
            ),
            {"id": zid, "event_id": event_id, "name": name, "source": source,
             "is_sample": is_sample, "g": geojson},
        )
    else:
        db.execute(
            text(
                "INSERT INTO flood_zones (id, event_id, name, source, is_sample, geom) "
                "VALUES (:id, :event_id, :name, :source, :is_sample, :g)"
            ),
            {"id": zid, "event_id": event_id, "name": name, "source": source,
             "is_sample": is_sample, "g": geojson},
        )
    return zid


def count_zones(db: Session, event_id: str, *, include_sample: bool = True) -> int:
    stmt = select(func.count()).select_from(FloodZone).where(FloodZone.event_id == event_id)
    if not include_sample:
        stmt = stmt.where(FloodZone.is_sample.is_(False))
    return int(db.scalar(stmt) or 0)


def events_with_non_sample_zones(db: Session, event_ids: list[str]) -> set[str]:
    """Event ids that have at least one zone with ``is_sample`` false."""
    if not event_ids:
        return set()
    rows = db.scalars(
        select(FloodZone.event_id).where(
            FloodZone.event_id.in_(event_ids),
            FloodZone.is_sample.is_(False),
        )
    ).all()
    return set(rows)


def _sample_sql(ignore_sample: bool) -> str:
    return " AND is_sample = :not_sample" if ignore_sample else ""


def _sample_params(ignore_sample: bool, params: dict) -> dict:
    if ignore_sample:
        return {**params, "not_sample": False}
    return params


def ensure_sample_zones(db: Session, event_id: str) -> int:
    """Idempotent runtime seed: insert the SAMPLE Odisha polygons for this
    event exactly once (guarded by row count). Flush only - callers commit.
    Returns the number of zones that existed after the call.
    """
    existing = count_zones(db, event_id)
    if existing:
        return existing
    for name, geojson in SAMPLE_ZONES:
        insert_zone(db, event_id=event_id, name=name, geojson=geojson)
    return len(SAMPLE_ZONES)


def zones_geojson(db: Session, event_id: str, *, include_sample: bool = True) -> list[dict]:
    """GeoJSON Features for one event.

    PostgreSQL: ``ST_AsGeoJSON(ST_Multi(ST_SimplifyPreserveTopology(geom, 0.001)))``
    (~100 m at this latitude - keeps payloads small without collapsing the
    shape). SQLite: the stored GeoJSON verbatim (already coarse).

    ``include_sample=False`` hides the hand-drawn layer (DEMO_MODE off).
    """
    ignore = not include_sample
    clause = _sample_sql(ignore)
    params = _sample_params(ignore, {"e": event_id})
    if _pg(db):
        rows = db.execute(
            text(
                "SELECT id, name, source, is_sample, "
                "ST_AsGeoJSON(ST_Multi(ST_SimplifyPreserveTopology(geom::geometry, 0.001))) AS gj "
                "FROM flood_zones WHERE event_id = :e" + clause + " ORDER BY name"
            ),
            params,
        ).all()
    else:
        rows = db.execute(
            text(
                "SELECT id, name, source, is_sample, geom AS gj "
                "FROM flood_zones WHERE event_id = :e" + clause + " ORDER BY name"
            ),
            params,
        ).all()
    features: list[dict] = []
    for zid, name, source, is_sample, gj in rows:
        features.append(
            {
                "type": "Feature",
                "id": zid,
                "properties": {
                    "id": zid,
                    "name": name,
                    "source": source,
                    "is_sample": bool(is_sample),
                    "event_id": event_id,
                },
                "geometry": json.loads(gj),
            }
        )
    return features


# ------------------------------------------------------------- evaluation


def evaluate_flood_signal(
    db: Session,
    event_id: str,
    points: list[tuple[float | None, float | None]],
    *,
    ignore_sample: bool | None = None,
) -> str:
    """Compute the report-level flood signal (see module docstring).

    When ``ignore_sample`` is omitted and ``DEMO_MODE`` is off, sample zones
    are ignored. An event whose only zones are hand-drawn then scores
    ``NO_FLOOD_LAYER``. The demo seeder passes ``ignore_sample=False`` so a
    ``--force`` seed still matches the sample layer it just inserted.
    """
    if ignore_sample is None:
        from .config import settings

        ignore_sample = not settings.demo_mode
    if count_zones(db, event_id, include_sample=not ignore_sample) == 0:
        return "NO_FLOOD_LAYER"
    gps = [(lat, lon) for lat, lon in points if lat is not None and lon is not None]
    if not gps:
        return "NO_GPS"
    clause = _sample_sql(ignore_sample)

    if _pg(db):
        any_near = False
        for lat, lon in gps:
            inside, near = db.execute(
                text(
                    "SELECT EXISTS ("
                    "  SELECT 1 FROM flood_zones z"
                    "  WHERE z.event_id = :eid" + clause + " AND ST_Intersects("
                    "    z.geom,"
                    "    ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)::geography)), "
                    "EXISTS ("
                    "  SELECT 1 FROM flood_zones z"
                    "  WHERE z.event_id = :eid" + clause + " AND ST_DWithin("
                    "    z.geom,"
                    "    ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)::geography, 500))"
                ),
                _sample_params(ignore_sample, {"eid": event_id, "lon": lon, "lat": lat}),
            ).one()
            if inside:
                return "INSIDE_FLOOD_ZONE"
            if near:
                any_near = True
        return "NEAR_FLOOD_ZONE" if any_near else "OUTSIDE_FLOOD_ZONE"

    # SQLite: load the event's polygons once, evaluate in Python.
    rows = db.execute(
        text("SELECT geom FROM flood_zones WHERE event_id = :e" + clause),
        _sample_params(ignore_sample, {"e": event_id}),
    ).all()
    polygons = [json.loads(r[0])["coordinates"] for r in rows]
    any_near = False
    for lat, lon in gps:
        for rings in polygons:
            if _point_in_multipolygon(lat, lon, rings):
                return "INSIDE_FLOOD_ZONE"
            if _distance_to_multipolygon_m(lat, lon, rings) <= NEAR_RADIUS_M:
                any_near = True
    return "NEAR_FLOOD_ZONE" if any_near else "OUTSIDE_FLOOD_ZONE"


# ------------------------------------------------- SQLite geometry helpers


def _point_in_ring(lat: float, lon: float, ring: list[list[float]]) -> bool:
    """Ray casting; ring is [[lon, lat], ...]."""
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > lat) != (yj > lat):
            if lon < (xj - xi) * (lat - yi) / (yj - yi + 1e-30) + xi:
                inside = not inside
        j = i
    return inside


def _point_in_multipolygon(lat: float, lon: float, rings_per_poly: list) -> bool:
    """GeoJSON MultiPolygon coordinates: [polygon=[outer, holes...], ...]."""
    for polygon in rings_per_poly:
        if not polygon:
            continue
        if _point_in_ring(lat, lon, polygon[0]):
            in_hole = any(_point_in_ring(lat, lon, h) for h in polygon[1:])
            if not in_hole:
                return True
    return False


def _seg_dist_m(
    lat: float, lon: float, a: tuple[float, float], b: tuple[float, float],
    lat0: float, lon0: float, cos_lat0: float,
) -> float:
    """Distance point->segment in metres via local equirectangular coords.

    a/b are (lat, lon); projection centred on the query point - error is
    millimetres at 500 m scale.
    """
    r = 6371000.0

    def xy(la: float, lo: float) -> tuple[float, float]:
        return (r * math.radians(lo - lon0) * cos_lat0, r * math.radians(la - lat0))

    px, py = xy(lat, lon)
    ax, ay = xy(*a)
    bx, by = xy(*b)
    dx, dy = bx - ax, by - ay
    if dx == 0 and dy == 0:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def _distance_to_multipolygon_m(lat: float, lon: float, rings_per_poly: list) -> float:
    """0.0 when inside; else metres to the nearest edge (holes ignored for
    distance - a point in a hole is 'near' the island edge anyway)."""
    if _point_in_multipolygon(lat, lon, rings_per_poly):
        return 0.0
    cos_lat0 = max(math.cos(math.radians(lat)), 1e-6)
    best = float("inf")
    for polygon in rings_per_poly:
        for ring in polygon:
            for i in range(len(ring) - 1):
                a = (ring[i][1], ring[i][0])
                b = (ring[i + 1][1], ring[i + 1][0])
                d = _seg_dist_m(lat, lon, a, b, lat, lon, cos_lat0)
                if d < best:
                    best = d
    return best


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()
