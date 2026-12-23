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

    consent_version: str = "2026-12-23.1"  # matches frontend CONSENT_VERSION (Stage 4)
    app_version: str = "0.1.0"

    # --- Officer auth (phase 4, guardrail 3) ---
    officer_username: str = "officer"
    officer_password_hash: str = ""  # bcrypt hash from OFFICER_PASSWORD_HASH; empty = login disabled
    jwt_secret: str = "dev-only-change-me-0123456789abcdef0123456789"  # >=32 bytes (PyJWT HS256 minimum)
    jwt_expiry_minutes: int = 60

    # --- Storage backends (phase 4, guardrail 7) ---
    storage_backend: str = "local"  # local | supabase
    storage_signing_secret: str = ""  # local signed URLs; falls back to jwt_secret
    supabase_url: str = ""
    supabase_service_role_key: str = ""
    storage_bucket: str = "crop-evidence-photos"

    # --- Phase 6 demo purge (decision D6) ---
    # Non-seed, non-deleted reports older than this are redacted by
    # python -m app.purge / POST /admin/purge (demo mode only).
    demo_purge_after_hours: int = 24
    # Fail-closed shared secret for POST /api/v1/admin/purge: while empty
    # (the default) the endpoint answers 403 for EVERY request - an empty
    # secret must never match an empty header.
    purge_secret: str = ""

    # --- Rate limiting (phase 4, guardrail 9) ---
    rate_limit_enabled: bool = True
    rate_limit_auth_per_min: int = 10
    rate_limit_write_per_min: int = 120


settings = Settings()
