"""Phase 6: admin endpoints (decision D6).

Only the demo purge lives here. Fail-closed by construction: while
``PURGE_SECRET`` is unset (the default) every request is rejected with 403 -
an empty configured secret must never match an empty header.
"""
from __future__ import annotations

import hmac

from fastapi import APIRouter, Depends, Header, HTTPException

from ..config import settings
from ..db import get_db
from ..purge import purge_expired_demo_data
from ..ratelimit import rate_limit
from ..storage import get_storage

router = APIRouter(prefix="/api/v1", tags=["admin"])


@router.post("/admin/purge")
def admin_purge(
    db=Depends(get_db),
    storage=Depends(get_storage),
    x_purge_secret: str | None = Header(default=None),
    _limit: None = Depends(rate_limit("auth")),
):
    """Idempotent 24h demo purge, called by the pg_cron/pg_net scheduler
    (deploy/purge_cron.sql) or manually with curl.

    Auth: shared ``X-Purge-Secret`` compared in constant time; the
    endpoint refuses outright while ``PURGE_SECRET`` is not configured
    (fail closed - plan fix 3) and refuses outside demo mode.
    """
    if not settings.purge_secret:
        # Fail closed: never compare against an empty configured secret.
        raise HTTPException(
            status_code=403, detail="Purge disabled (PURGE_SECRET not configured)"
        )
    if not x_purge_secret or not hmac.compare_digest(
        x_purge_secret.encode("utf-8"), settings.purge_secret.encode("utf-8")
    ):
        raise HTTPException(status_code=403, detail="Invalid purge secret")
    if not settings.demo_mode:
        raise HTTPException(status_code=403, detail="Purge only runs in demo mode")
    return purge_expired_demo_data(db, storage=storage)
