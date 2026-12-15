"""Engine, session factory, declarative base."""
from __future__ import annotations

from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import settings


class Base(DeclarativeBase):
    pass


engine = create_engine(settings.database_url, pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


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
