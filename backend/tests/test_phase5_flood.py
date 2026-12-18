"""Phase 5: flood layer + flood_signal - all five states, both dialects.

The same fixtures and expectations run on SQLite (pure-Python ray casting)
and PostGIS (geography SQL) - that pairing IS the parity check. The PG-only
EXPLAIN test proves the GiST index on (geom::geography) is what serves the
500 m band query (with the honest caveat that a handful of rows would let a
planner prefer a seq scan, hence ``enable_seqscan = off``).
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from pathlib import Path

import pytest
from sqlalchemy import text

from app.constants import SEED_EVENT_ID
from app.models import Event, Photo, Report
from app.flood import SAMPLE_ZONES, count_zones, ensure_sample_zones

from .helpers import (
    create_report,
    put_photo_meta,
    submit,
    tiny_jpeg_bytes,
)


def _other_event(db_factory) -> str:
    """A second event with NO flood zones (scoping + NO_FLOOD_LAYER)."""
    db = db_factory()
    eid = str(uuid.uuid4())
    db.add(
        Event(
            id=eid,
            name="Event without layer",
            region="Odisha",
            starts_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
            is_active=False,
        )
    )
    db.commit()
    db.close()
    return eid


def _signal(db_factory, rid: str) -> str | None:
    db = db_factory()
    signal = db.get(Report, rid).flood_signal
    db.close()
    return signal


def _submit_with_gps(client, token, payload, lat=None, lon=None, event_id=None):
    overrides = {"event_id": event_id} if event_id else {}
    rid = create_report(client, token, {**payload, **overrides})
    res, pid = put_photo_meta(
        client, rid, token, tiny_jpeg_bytes(), kind="WIDE", lat=lat, lon=lon
    )
    assert res.status_code == 201, res.text
    res = submit(client, rid, token, [pid])
    assert res.status_code == 200, res.text
    return rid


# ------------------------------------------------------------- five states


def test_signal_no_flood_layer(client, token, payload, db_factory):
    from .helpers import insert_test_zone

    eid = _other_event(db_factory)
    # Even a zone somewhere else (on the seed event) must not leak in.
    db = db_factory()
    insert_test_zone(db, SEED_EVENT_ID, 19.9, 85.9)
    db.close()
    rid = _submit_with_gps(client, token, payload, lat=19.9, lon=85.9, event_id=eid)
    assert _signal(db_factory, rid) == "NO_FLOOD_LAYER"


def test_signal_no_gps(client, token, payload, db_factory):
    from .helpers import insert_test_zone

    db = db_factory()
    insert_test_zone(db, SEED_EVENT_ID, 19.9, 85.9)
    db.close()
    rid = _submit_with_gps(client, token, payload)  # photo without GPS
    assert _signal(db_factory, rid) == "NO_GPS"


def test_signal_inside_zone(client, token, payload, db_factory):
    from .helpers import insert_test_zone

    db = db_factory()
    insert_test_zone(db, SEED_EVENT_ID, 19.9, 85.9, half_deg=0.01)
    db.close()
    rid = _submit_with_gps(client, token, payload, lat=19.9, lon=85.9)
    assert _signal(db_factory, rid) == "INSIDE_FLOOD_ZONE"


def test_signal_near_zone(client, token, payload, db_factory):
    from .helpers import insert_test_zone

    db = db_factory()
    insert_test_zone(db, SEED_EVENT_ID, 19.9, 85.9, half_deg=0.01)  # edge ~1.11 km out
    db.close()
    # ~300 m beyond the north edge -> within the 500 m band
    rid = _submit_with_gps(client, token, payload, lat=19.9 + 0.0127, lon=85.9)
    assert _signal(db_factory, rid) == "NEAR_FLOOD_ZONE"


def test_signal_outside_zone(client, token, payload, db_factory):
    from .helpers import insert_test_zone

    db = db_factory()
    insert_test_zone(db, SEED_EVENT_ID, 19.9, 85.9, half_deg=0.01)
    db.close()
    rid = _submit_with_gps(client, token, payload, lat=19.9, lon=86.4)  # ~52 km east
    assert _signal(db_factory, rid) == "OUTSIDE_FLOOD_ZONE"


def test_signal_event_scoping(client, token, payload, db_factory):
    """A zone on another event can never classify this report."""
    from .helpers import insert_test_zone

    eid = _other_event(db_factory)
    db = db_factory()
    insert_test_zone(db, eid, 19.9, 85.9)  # zone belongs to the OTHER event
    db.close()
    rid = _submit_with_gps(client, token, payload, lat=19.9, lon=85.9)
    # Seed event itself has no zones here -> layer absence, not INSIDE.
    assert _signal(db_factory, rid) == "NO_FLOOD_LAYER"


def test_signal_multi_photo_precedence(client, token, payload, db_factory):
    """Any inside photo beats near/outside (spec precedence)."""
    from .helpers import insert_test_zone

    db = db_factory()
    insert_test_zone(db, SEED_EVENT_ID, 19.9, 85.9, half_deg=0.01)
    db.close()
    rid = create_report(client, token, payload)
    res, p1 = put_photo_meta(
        client, rid, token, tiny_jpeg_bytes((1, 2, 3)), kind="WIDE",
        lat=19.9, lon=85.9,  # inside
    )
    assert res.status_code == 201
    res, p2 = put_photo_meta(
        client, rid, token, tiny_jpeg_bytes((4, 5, 6)), kind="CLOSEUP",
        lat=19.9, lon=86.4,  # 52 km outside
    )
    assert res.status_code == 201
    res = submit(client, rid, token, [p1, p2])
    assert res.status_code == 200
    assert _signal(db_factory, rid) == "INSIDE_FLOOD_ZONE"


def test_signal_only_on_first_submit(client, token, payload, db_factory):
    """Idempotent retries never rewrite the receipt (P5-5.3): a zone that
    appears AFTER submit must not change the stored signal."""
    from .helpers import insert_test_zone

    rid = _submit_with_gps(client, token, payload)  # no zones yet
    assert _signal(db_factory, rid) == "NO_FLOOD_LAYER"
    db = db_factory()
    insert_test_zone(db, SEED_EVENT_ID, 19.9, 85.9)
    db.close()
    # Retry with the same photo set -> same receipt, signal untouched.
    db = db_factory()
    photo_ids = [
        p.id for p in db.query(Photo).filter_by(report_id=rid).all()
    ]
    db.close()
    res = submit(client, rid, token, photo_ids)
    assert res.status_code == 200, res.text
    assert _signal(db_factory, rid) == "NO_FLOOD_LAYER"  # unchanged


# ------------------------------------------------------- zones GeoJSON API


def test_flood_zones_endpoint_auth_and_shape(
    client, token, payload, officer_headers, demo_headers
):
    # no token -> 401 (require_officer)
    res = client.get(f"/api/v1/events/{SEED_EVENT_ID}/flood-zones")
    assert res.status_code == 401
    # unknown event -> 404 (after auth)
    res = client.get(
        "/api/v1/events/00000000-0000-0000-0000-000000000000/flood-zones",
        headers=officer_headers,
    )
    assert res.status_code == 404
    # OFFICER: full FeatureCollection with SAMPLE metadata
    res = client.get(
        f"/api/v1/events/{SEED_EVENT_ID}/flood-zones", headers=officer_headers
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["type"] == "FeatureCollection"
    assert isinstance(body["features"], list) and len(body["features"]) == 5
    feat = body["features"][0]
    assert feat["geometry"]["type"] == "MultiPolygon"
    props = feat["properties"]
    assert props["is_sample"] is True and props["source"] == "SAMPLE_DATA"
    assert props["event_id"] == SEED_EVENT_ID
    meta = body["metadata"]
    assert meta["zone_count"] == 5 and meta["is_sample"] is True
    assert meta["sources"] == ["SAMPLE_DATA"]
    assert "never counts against a farmer" in meta["note"]
    # DEMO_OFFICER may inspect the synthetic overlay (P5-5 decision #5)
    res = client.get(
        f"/api/v1/events/{SEED_EVENT_ID}/flood-zones", headers=demo_headers
    )
    assert res.status_code == 200


def test_active_endpoint_seeds_layer_idempotently(client, officer_headers):
    res = client.get("/api/v1/events/active")
    assert res.status_code == 200
    # Phase-1 stub shape unchanged:
    flood = res.json()["flood"]
    assert flood["type"] == "FeatureCollection" and flood["features"] == []
    assert flood["source"]["is_synthetic"] is True

    res = client.get(
        f"/api/v1/events/{SEED_EVENT_ID}/flood-zones", headers=officer_headers
    )
    assert res.json()["metadata"]["zone_count"] == len(SAMPLE_ZONES)
    # running it again must not duplicate rows
    res = client.get(
        f"/api/v1/events/{SEED_EVENT_ID}/flood-zones", headers=officer_headers
    )
    assert res.json()["metadata"]["zone_count"] == len(SAMPLE_ZONES)


def test_ensure_sample_zones_guard(db_factory):
    db = db_factory()
    assert count_zones(db, SEED_EVENT_ID) == 0
    n = ensure_sample_zones(db, SEED_EVENT_ID)
    db.commit()
    assert n == len(SAMPLE_ZONES)
    assert ensure_sample_zones(db, SEED_EVENT_ID) == len(SAMPLE_ZONES)  # guarded
    db.close()


# --------------------------------------------------------- PG EXPLAIN proof


def test_explain_uses_gist_index(db_factory):
    """EXPLAIN (ANALYZE, BUFFERS) proof for REPORT.md (PostgreSQL only).

    Honest methodology (fix P5-5.2): a 5-row layer lets the planner prefer
    a seq/btree scan even when the GiST index exists, which would PROVE
    nothing. So this test seeds a realistically large layer (2000 zones,
    the kind a real Sentinel-1 tiling would produce), runs ANALYZE, and
    asserts the production-shaped band query - event_id predicate +
    ST_DWithin on geography - is served by ix_flood_zones_geom_geography.
    No enable_seqscan tricks: the planner must choose the index on its own.
    """
    from app.flood import insert_zone
    from tests.helpers import insert_test_zone, square_zone_geojson

    db = db_factory()
    try:
        if db.get_bind().dialect.name != "postgresql":
            pytest.skip("EXPLAIN GiST proof is PostgreSQL-only")
        # Target zone + grid of distractors, all on the seed event.
        insert_test_zone(db, SEED_EVENT_ID, 19.9, 85.9, half_deg=0.01, name="TARGET")
        k = 0
        for i in range(44):
            for j in range(46):
                if k >= 1999:
                    break
                lat = 17.7 + 0.1 * i
                lon = 81.4 + 0.115 * j
                if abs(lat - 19.9) < 0.05 and abs(lon - 85.9) < 0.05:
                    continue
                insert_zone(
                    db,
                    event_id=SEED_EVENT_ID,
                    name=f"GRID {k}",
                    geojson=square_zone_geojson(lat, lon, 0.005),
                )
                k += 1
            if k >= 1999:
                break
        db.commit()
        db.execute(text("ANALYZE flood_zones"))
        rows = db.execute(
            text(
                "EXPLAIN (ANALYZE, BUFFERS) "
                "SELECT id FROM flood_zones z "
                "WHERE z.event_id = :eid AND ST_DWithin("
                "  z.geom,"
                "  ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)::geography, 500)"
            ),
            {"eid": SEED_EVENT_ID, "lon": 85.9, "lat": 19.9},
        ).all()
        plan = "\n".join(str(r[0]) for r in rows)
        assert "ix_flood_zones_geom_geography" in plan, plan
        Path("/tmp/pg_explain_phase5.txt").write_text(plan + "\n")
    finally:
        db.close()
