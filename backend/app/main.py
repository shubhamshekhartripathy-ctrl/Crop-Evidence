"""FastAPI application entrypoint."""
from __future__ import annotations

import logging

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from .config import settings
from .middleware import request_id_middleware
from .routers import admin, auth, events, health, officer, reports, storage_local
from .storage import StorageError

# One structured line per request (request_id from the middleware below).
logging.basicConfig(level=logging.INFO, format="%(message)s")

app = FastAPI(
    title="Crop Damage Evidence Companion API",
    version=settings.app_version,
    description=(
        "Evidence companion only. Not an official portal; does not file "
        "insurance intimation or relief claims."
    ),
)

# Strict CORS: named methods, named headers (X-Upload-Token must be listed).
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "PUT", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-Upload-Token", "Authorization", "X-Request-ID", "X-Client-Time"],
)

# Request-ID runs outermost so every response (incl. CORS preflights) echoes it.
app.add_middleware(BaseHTTPMiddleware, dispatch=request_id_middleware)


@app.exception_handler(StorageError)
async def storage_error_handler(request, exc: StorageError):
    """Upstream storage failure (Supabase) -> 502, never a leaked public URL."""
    return JSONResponse(status_code=502, content={"detail": "Storage backend unavailable"})

app.include_router(health.router)
app.include_router(events.router)
# reports BEFORE officer: keeps GET /reports/summary ahead of /reports/{id}.
app.include_router(reports.router)
app.include_router(admin.router)
app.include_router(officer.router)
app.include_router(auth.router)
app.include_router(storage_local.router)
