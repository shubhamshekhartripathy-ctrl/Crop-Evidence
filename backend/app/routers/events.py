"""GET /api/v1/events/active + phase 5 flood-zones layer.

Phase 1: flood FeatureCollection on /events/active is an explicit empty
stub with source metadata (is_synthetic=true) - its SHAPE is a tested
contract and stays. Phase 5 serves the real layer from
``GET /events/{event_id}/flood-zones`` (officer JWT, DEMO_OFFICER allowed
per P5-5: the SAMPLE overlay is synthetic data everyone may inspect).

Layer content: hand-drawn SAMPLE DATA polygons for the Kharif-2026 seed
event, seeded idempotently at runtime by ``ensure_sample_zones`` (row-count
guarded) - also called here so the officer map always has a layer to fetch
even on databases created by ``create_all`` (tests) instead of migrations.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import require_officer
from ..config import settings
from ..db import get_db
from ..flood import ensure_sample_zones, zones_geojson
from ..models import Event
from ..schemas import ActiveEventsOut, EventOut

router = APIRouter(prefix="/api/v1", tags=["events"])


@router.get("/events/active", response_model=ActiveEventsOut)
def active_events(db: Session = Depends(get_db)) -> ActiveEventsOut:
    events = db.scalars(
        select(Event).where(Event.is_active.is_(True)).order_by(Event.starts_at.desc())
    ).all()
    # Phase 5: make sure every active event has its SAMPLE layer (idempotent,
    # count-guarded). Shape of the flood stub below is unchanged (phase-1
    # contract); the real features live on GET /events/{id}/flood-zones.
    # Stage 4: never insert the hand-drawn layer when DEMO_MODE is off.
    if settings.demo_mode:
        for event in events:
            ensure_sample_zones(db, event.id)
        db.commit()
    return ActiveEventsOut(
        events=[EventOut.model_validate(e, from_attributes=True) for e in events],
        flood={
            "type": "FeatureCollection",
            "features": [],
            "source": {
                "provider": "none",
                "is_synthetic": True,
                "note": (
                    "Layer features are served by GET /events/{event_id}/flood-zones "
                    "(phase 5) with a SAMPLE DATA badge when synthetic."
                ),
            },
        },
    )


@router.get("/events/{event_id}/flood-zones")
def event_flood_zones(
    event_id: str,
    claims: dict = Depends(require_officer),
    db: Session = Depends(get_db),
):
    """Officer-authenticated GeoJSON layer for the Officer Map toggle (5).

    GeoJSON FeatureCollection: each feature carries ``name``, ``source``,
    ``is_sample`` and ``event_id`` in properties; collection-level metadata
    repeats ``is_sample`` so the UI can badge the whole overlay without
    scanning features. PG applies ``ST_SimplifyPreserveTopology(geom,
    0.001)``; SQLite returns the stored (already coarse) GeoJSON.
    """
    event = db.get(Event, event_id)
    if event is None:
        raise HTTPException(status_code=404, detail="Unknown event id")
    # Stage 4: a non-demo officer must not insert or receive sample polygons.
    if settings.demo_mode:
        ensure_sample_zones(db, event_id)
        db.commit()
        features = zones_geojson(db, event_id)
    else:
        features = zones_geojson(db, event_id, include_sample=False)
    sources = sorted({f["properties"]["source"] for f in features})
    return {
        "type": "FeatureCollection",
        "features": features,
        "metadata": {
            "event_id": event_id,
            "event_name": event.name,
            "zone_count": len(features),
            "is_sample": bool(features) and all(
                f["properties"]["is_sample"] for f in features
            ),
            "sources": sources,
            "note": (
                "SAMPLE DATA is hand-drawn, not observed. OUTSIDE_FLOOD_ZONE "
                "never counts against a farmer: SAR misses shallow, receded "
                "and canopy-masked water."
            ),
        },
    }
