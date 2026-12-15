"""GET /api/v1/events/active - events + simplified flood GeoJSON.

Phase 1: flood FeatureCollection is an explicit empty stub with source
metadata (is_synthetic=true). Phase 5 replaces features with a real
Sentinel-1 extent or hand-drawn SAMPLE DATA polygons.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Event
from ..schemas import ActiveEventsOut, EventOut

router = APIRouter(prefix="/api/v1", tags=["events"])


@router.get("/events/active", response_model=ActiveEventsOut)
def active_events(db: Session = Depends(get_db)) -> ActiveEventsOut:
    events = db.scalars(
        select(Event).where(Event.is_active.is_(True)).order_by(Event.starts_at.desc())
    ).all()
    return ActiveEventsOut(
        events=[EventOut.model_validate(e, from_attributes=True) for e in events],
        flood={
            "type": "FeatureCollection",
            "features": [],
            "source": {
                "provider": "none",
                "is_synthetic": True,
                "note": "Flood layers arrive in phase 5 (SAMPLE DATA badge if synthetic).",
            },
        },
    )
