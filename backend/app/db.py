"""Engine, session factory, declarative base.

The engine is created on first use, not at import. An empty ``DATABASE_URL``
must not crash ``import app.db`` or ``python -m app.purge`` before ``main``
can refuse it. ``Base`` stays importable so Alembic can load metadata without
opening a connection.
"""
from __future__ import annotations

from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import settings


class Base(DeclarativeBase):
    pass


class DatabaseUrlError(RuntimeError):
    """``DATABASE_URL`` is empty or has no scheme. Callers exit 2."""

    def __init__(self) -> None:
        super().__init__("database_url_empty")


def database_url_usable(url: str | None) -> bool:
    if url is None:
        return False
    stripped = url.strip()
    return bool(stripped) and "://" in stripped


_engine: Engine | None = None
_session_factory: sessionmaker[Session] | None = None


def reset_engine() -> None:
    """Drop a cached engine. Tests use this after changing ``DATABASE_URL``."""
    global _engine, _session_factory
    if _engine is not None:
        _engine.dispose()
    _engine = None
    _session_factory = None


def get_engine() -> Engine:
    """Open the engine on first use. Empty URL raises ``DatabaseUrlError``."""
    global _engine
    if _engine is None:
        url = settings.database_url
        if not database_url_usable(url):
            raise DatabaseUrlError()
        _engine = create_engine(url, pool_pre_ping=True)
    return _engine


def SessionLocal() -> Session:
    """One session. Same call shape as the old sessionmaker instance."""
    global _session_factory
    if _session_factory is None:
        _session_factory = sessionmaker(
            bind=get_engine(), autoflush=False, expire_on_commit=False
        )
    return _session_factory()


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency: one session per request, closed at the end."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def insert_ignore(session: Session, model, values: dict) -> object:
    """INSERT ... ON CONFLICT (id) DO NOTHING, portable across backends.

    Spec section 5 mandates the ON CONFLICT form so two concurrent uploads of
    the same client UUID cannot create two rows. SQLAlchemy's generic insert()
    has no ON CONFLICT helper, so we pick the dialect insert explicitly:
    postgresql.insert for prod (Supabase/PostGIS), sqlite.insert for tests.

    CAVEAT (learned on real Postgres in Gate 0): psycopg3 reports
    ``rowcount == -1`` for ON CONFLICT statements, so callers must not branch
    on rowcount - verify by reading the row back after commit instead.
    """
    dialect = session.get_bind().dialect.name
    if dialect == "postgresql":
        from sqlalchemy.dialects.postgresql import insert as dialect_insert
    else:
        from sqlalchemy.dialects.sqlite import insert as dialect_insert

    stmt = (
        dialect_insert(model)
        .values(**values)
        .on_conflict_do_nothing(index_elements=["id"])
    )
    return session.execute(stmt)
