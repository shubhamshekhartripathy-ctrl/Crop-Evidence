"""GET /api/v1/health - includes a real database check (spec section 5)."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..schemas import HealthOut

router = APIRouter(prefix="/api/v1", tags=["health"])


@router.get("/health", response_model=HealthOut)
def health(db: Session = Depends(get_db)) -> HealthOut:
    db_status = "ok"
    try:
        db.execute(text("SELECT 1"))
    except Exception:  # noqa: BLE001 - the point is to report, not to crash
        db_status = "error"
    return HealthOut(
        status="ok" if db_status == "ok" else "degraded",
        db=db_status,
        demo_mode=settings.demo_mode,
        version=settings.app_version,
    )
