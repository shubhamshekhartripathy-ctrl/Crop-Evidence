"""Local signed-URL endpoint (guardrail 7, local backend only).

Mirrors the Supabase signed-URL contract (``?exp=&sig=``) so the frontend
has ONE code path: it never knows which storage driver is behind the URL.
``sig`` = HMAC-SHA256 over ``"{storage_key}:{exp}"`` with
``STORAGE_SIGNING_SECRET`` (falls back to ``JWT_SECRET`` in dev), compared
constant-time, 300 s default lifetime.
"""
from __future__ import annotations

import hmac
import mimetypes
import time

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse

from ..config import settings
from ..storage import LocalDiskStorage, get_storage, local_signature

router = APIRouter(prefix="/api/v1/storage/local", tags=["storage"])


@router.get("/{storage_key:path}")
def serve_local_photo(
    storage_key: str,
    exp: int,
    sig: str,
    storage: LocalDiskStorage = Depends(get_storage),
):
    if exp < int(time.time()):
        raise HTTPException(status_code=403, detail="Signed URL expired")
    if not hmac.compare_digest(local_signature(storage_key, exp), sig):
        raise HTTPException(status_code=403, detail="Invalid signature")
    if not isinstance(storage, LocalDiskStorage):
        # Signed local URLs are only issued by the local driver.
        raise HTTPException(status_code=404, detail="Not found")
    path = storage.path_for(storage_key)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Not found")
    media_type = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
    return FileResponse(path, media_type=media_type)
