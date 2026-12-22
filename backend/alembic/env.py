"""Alembic environment.

GUARDRAIL (spec section 4): autogenerate must never propose dropping
PostGIS/Tiger bookkeeping tables. ``spatial_ref_sys`` is created by the
postgis extension; tiger/topology tables come with Tiger geocoder. An
unfiltered autogenerate would diff them as "tables to drop".
"""
from __future__ import annotations

import os
import sys
from logging.config import fileConfig
from pathlib import Path

from alembic import context
from sqlalchemy import engine_from_config, pool

# Make `app` importable when alembic runs from backend/.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import settings  # noqa: E402
from app.db import Base  # noqa: E402
from app import models  # noqa: F401,E402  (register tables on Base.metadata)

config = context.config
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# DATABASE_URL env wins (CI/tests point at the service container); settings
# already read the same var in production.
config.set_main_option(
    "sqlalchemy.url",
    os.environ.get("DATABASE_URL", settings.database_url),
)
target_metadata = Base.metadata

_PROTECTED_TABLES = {
    "addr",
    "addrfeat",
    "bg",
    "county",
    "county_lookup",
    "countysub_lookup",
    "cousub",
    "direction_lookup",
    "edges",
    "faces",
    "featnames",
    "geocode_settings",
    "geocode_settings_default",
    "layer",
    "loader_lookuptables",
    "loader_platform",
    "loader_variables",
    "pagc_gaz",
    "pagc_lex",
    "pagc_rules",
    "place",
    "place_lookup",
    "secondary_unit_lookup",
    "spatial_ref_sys",
    "state",
    "state_lookup",
    "street_type_lookup",
    "tabblock",
    "tabblock20",
    "topology",
    "tract",
    "zcta5",
    "zip_lookup",
    "zip_lookup_all",
    "zip_lookup_base",
    "zip_state",
    "zip_state_loc",
}
_PROTECTED_SCHEMAS = {"tiger", "topology"}


def _object_schema(object):
    schema = getattr(object, "schema", None)
    if schema is None:
        schema = getattr(getattr(object, "table", None), "schema", None)
    return schema


def _object_table_name(object):
    table = getattr(object, "table", None)
    return getattr(table, "name", None)


def include_object(object, name, type_, reflected, compare_to):
    """Exclude PostGIS/Tiger bookkeeping tables from autogenerate diffs."""
    if _object_schema(object) in _PROTECTED_SCHEMAS:
        return False
    table_name = name if type_ == "table" else _object_table_name(object)
    if table_name in _PROTECTED_TABLES:
        return False
    if type_ == "table" and name is not None:
        if name.startswith("tiger") or name.startswith("topology"):
            return False
    return True


def run_migrations_offline() -> None:
    context.configure(
        url=config.get_main_option("sqlalchemy.url"),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        include_object=include_object,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            include_object=include_object,
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
