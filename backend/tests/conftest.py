"""Test fixtures: SQLite by default, real Postgres when TEST_DATABASE_URL is set.

Why both: SQLite keeps the unit loop at seconds; the Postgres run (locally via
Docker/native PostGIS, in CI via a postgis service container) proves dialect
parity - ON CONFLICT, JSONB, timestamptz, CHECK constraints, FOR UPDATE.

Schema on Postgres is created by the REAL migrations (alembic upgrade head) so
tests exercise the same DDL as production; each test starts from TRUNCATE'd
tables (the seeded event row is kept).
"""
from __future__ import annotations

import os
from pathlib import Path

import bcrypt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from app.config import settings
from app.constants import SEED_EVENT_ID, SEED_EVENT_NAME, SEED_EVENT_REGION, SEED_EVENT_STARTS_AT
from app.db import Base, get_db
from app.main import app
from app.models import Event
from app.storage import LocalDiskStorage, get_storage

# Officer test credentials (used by the autouse settings fixture + login helpers).
_TEST_OFFICER_PASSWORD = "correct-horse-battery"
_TEST_OFFICER_HASH = bcrypt.hashpw(
    _TEST_OFFICER_PASSWORD.encode("utf-8"), bcrypt.gensalt(rounds=4)
).decode("utf-8")

TEST_DB_URL = os.environ.get("TEST_DATABASE_URL")
_pg_engine = None
_pg_schema_ready = False


def _engine_for_tests(tmp_path: Path):
    """File-based SQLite (thread-safe for the concurrency tests) or Postgres."""
    global _pg_engine, _pg_schema_ready
    if TEST_DB_URL:
        if _pg_engine is None:
            _pg_engine = create_engine(TEST_DB_URL, pool_pre_ping=True)
            # Build schema with the real migrations - production DDL parity.
            os.environ.setdefault("DATABASE_URL", TEST_DB_URL)
            from alembic import command
            from alembic.config import Config

            cfg = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
            if not _pg_schema_ready:
                command.upgrade(cfg, "head")
                _pg_schema_ready = True
        return _pg_engine
    return create_engine(
        f"sqlite+pysqlite:///{tmp_path / 'test.db'}",
        connect_args={"check_same_thread": False, "timeout": 20},
    )


def _clean_tables(engine) -> None:
    with engine.begin() as conn:
        if engine.dialect.name == "postgresql":
            # audit_events has a NON-cascading FK to reports (audit history
            # outlives redaction), so it must be listed explicitly - TRUNCATE
            # would otherwise fail the FK check. storage_cleanup_queue has no
            # FK but is listed for completeness (phase 4).
            conn.execute(
                text(
                    "TRUNCATE TABLE audit_events, photos, reports, "
                    "storage_cleanup_queue, flood_zones RESTART IDENTITY CASCADE"
                )
            )
        else:  # sqlite - per-test file database is already empty
            pass


@pytest.fixture(autouse=True)
def _test_settings(monkeypatch):
    """Deterministic officer/rate-limit/storage settings for every test.

    Rate limiting is OFF by default (guardrail: bypassable in unit tests);
    ``test_phase4a_officer.py::test_rate_limit_429`` flips it on locally.
    """
    monkeypatch.setattr(settings, "rate_limit_enabled", False)
    monkeypatch.setattr(settings, "rate_limit_auth_per_min", 10)
    monkeypatch.setattr(settings, "rate_limit_write_per_min", 120)
    monkeypatch.setattr(settings, "jwt_secret", "unit-test-jwt-secret-0123456789abcdef0123")
    monkeypatch.setattr(settings, "jwt_expiry_minutes", 60)
    monkeypatch.setattr(settings, "officer_username", "chief")
    monkeypatch.setattr(settings, "officer_password_hash", _TEST_OFFICER_HASH)
    monkeypatch.setattr(settings, "demo_mode", True)
    monkeypatch.setattr(settings, "storage_backend", "local")
    monkeypatch.setattr(settings, "storage_signing_secret", "unit-test-storage-secret-0123456789abcdef")
    yield


@pytest.fixture()
def db_factory(tmp_path):
    engine = _engine_for_tests(tmp_path)
    if not TEST_DB_URL:
        Base.metadata.create_all(engine)
    _clean_tables(engine)
    TestingSession = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

    # Seed the same event the migration seeds (idempotent on both backends).
    db = TestingSession()
    if db.get(Event, SEED_EVENT_ID) is None:
        from datetime import datetime

        db.add(
            Event(
                id=SEED_EVENT_ID,
                name=SEED_EVENT_NAME,
                region=SEED_EVENT_REGION,
                starts_at=datetime.fromisoformat(SEED_EVENT_STARTS_AT),
                is_active=True,
            )
        )
        db.commit()
    db.close()
    return TestingSession


@pytest.fixture()
def storage(tmp_path):
    return LocalDiskStorage(tmp_path / "storage")


@pytest.fixture()
def client(db_factory, storage):
    def override_db():
        db = db_factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_storage] = lambda: storage

    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


@pytest.fixture()
def token() -> str:
    return "t" * 64  # 64-char fake high-entropy token


@pytest.fixture()
def officer_headers(client) -> dict:
    """Fresh OFFICER JWT from the real /auth/login endpoint."""
    res = client.post(
        "/api/v1/auth/login",
        json={"username": "chief", "password": _TEST_OFFICER_PASSWORD},
    )
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


@pytest.fixture()
def demo_headers(client) -> dict:
    """Fresh DEMO_OFFICER JWT (settings.demo_mode is true by default)."""
    res = client.post("/api/v1/auth/demo-login")
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


@pytest.fixture()
def payload() -> dict:
    return {
        "event_id": SEED_EVENT_ID,
        "farmer_name": "Test Farmer",
        "phone": "9876543210",
        "district": "PURI",
        "village": "Test village",
        "survey_number": "123/4",
        "tenure": "OWNER",
        "crop_type": "PADDY",
        "claim_type": "INSURED_PMFBY",
        "insurance_application_no": "APP-1",
        "damage_observed_at": "2026-12-01T10:00:00+05:30",
        "damaged_area_acres": 1.5,
        "estimated_loss_pct": 40,
        "filed_by_helper": False,
        "submitted_locale": "or",
        "consent_at": "2026-12-01T11:00:00Z",
        "consent_version": "2026-12-10.1",
    }
