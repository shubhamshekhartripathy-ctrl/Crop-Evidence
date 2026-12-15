"""Application settings. Every knob is an env var in production (Render)."""
from __future__ import annotations

from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Local dev default points at docker-compose.yml (host port 5433).
    # Render must use the Supabase *pooler* URL (IPv6-only direct connections
    # are unreachable from Render's IPv4-only outbound) - see deploy notes.
    database_url: str = "postgresql+psycopg://crop:crop@localhost:5433/crop_evidence"

    storage_dir: Path = Path("var/storage")

    # DEMO_MODE=true on the public site: synthetic seed banner, public
    # non-PII summary list. See README "Demo mode".
    demo_mode: bool = True

    cors_origins: list[str] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]

    # Upload guards (phase 1 requirement: size limit must exist at first deploy).
    max_upload_bytes: int = 5 * 1024 * 1024  # 5 MB per photo request
    max_image_pixels: int = 24_000_000  # ~24 MP decode cap

    consent_version: str = "2026-12-10.1"
    app_version: str = "0.1.0"


settings = Settings()
