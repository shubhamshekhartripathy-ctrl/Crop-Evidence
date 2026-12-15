"""FastAPI application entrypoint."""
from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import settings
from .routers import events, health, reports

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
    allow_headers=["Content-Type", "X-Upload-Token", "Authorization"],
)

app.include_router(health.router)
app.include_router(events.router)
app.include_router(reports.router)
