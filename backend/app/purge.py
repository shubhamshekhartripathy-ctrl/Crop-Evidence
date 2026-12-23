"""24-hour demo purge (phase 6, decision D6).

Redacts demo reports that have outlived the demo window using the EXACT
phase-4B tombstone logic (``redact_report_tx`` - one shared function, so
the audit hash chain is never reimplemented), then drains the storage
cleanup queue. Three schedulers call this one core:

* primary   - Supabase ``pg_cron`` -> ``pg_net`` -> ``POST /api/v1/admin/purge``
              (``deploy/purge_cron.sql``; zero cost, no GitHub-activity dependency)
* fallback  - GitHub Actions ``schedule`` -> ``python -m app.purge``
              (documented caveat: GH disables scheduled workflows after 60
              days of repository inactivity)
* manual    - ``python -m app.purge [--force] [--hours N] [--dry-run]``

Guardrails (plan fix 3 / spec section 4):
* refuses to run when ``DEMO_MODE=false`` unless explicitly forced;
* ``is_seed`` sample reports and ``flood_zones`` are NEVER touched;
* every candidate is re-locked with ``SELECT ... FOR UPDATE`` inside
  ``redact_report_tx`` and skipped if a concurrent delete already
  tombstoned it;
* age column is ``reports.received_at`` (server receipt time, set on
  insert for drafts and submissions alike - ``reports`` has no
  ``created_at``; recorded in DECISIONS D25).
"""
from __future__ import annotations

import argparse
import json
import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import settings
from .models import AuditActor, Report

log = logging.getLogger("app.purge")


def purge_expired_demo_data(
    db: Session,
    *,
    storage=None,
    hours: int | None = None,
    now: datetime | None = None,
    force: bool = False,
    dry_run: bool = False,
) -> dict:
    """Tombstone-redact non-seed demo reports older than the demo window
    and drain ``storage_cleanup_queue``. Idempotent: a second run finds
    nothing left to purge.

    Returns a JSON-safe stats dict (never raises for the guard rails -
    a refused run reports ``refused: true`` so schedulers can log it).
    """
    if not settings.demo_mode and not force:
        log.warning(
            "purge refused: DEMO_MODE=false (run with --force to override)"
        )
        return {
            "refused": True,
            "reason": "demo_mode_disabled",
            "purged": 0,
            "skipped_concurrent": 0,
            "photos_removed": 0,
            "queued_for_cleanup": 0,
            "queue_drained": {"processed": 0, "deleted": 0, "failed": 0},
        }

    # Imported here: the shared tombstone helpers live with the tombstone
    # route (single source of truth), and reports.py does not import us.
    from .routers.reports import (
        delete_photos_after_commit,
        redact_report_tx,
        retry_storage_cleanup,
    )
    from .storage import get_storage

    if storage is None:
        storage = get_storage()
    effective_hours = hours if hours is not None else settings.demo_purge_after_hours
    cutoff = (now or datetime.now(timezone.utc)) - timedelta(hours=effective_hours)

    candidate_ids = list(
        db.scalars(
            select(Report.id).where(
                Report.is_seed.is_(False),
                Report.deleted_at.is_(None),
                Report.received_at <= cutoff,
            )
        ).all()
    )

    purged = skipped = photos_removed = queued = 0
    for rid in candidate_ids:
        if dry_run:
            purged += 1
            continue
        # Re-locked inside; skips rows a concurrent delete tombstoned.
        redacted, storage_keys = redact_report_tx(db, rid, AuditActor.SYSTEM)
        if not redacted:
            skipped += 1
            continue
        stats = delete_photos_after_commit(db, storage, rid, storage_keys)
        purged += 1
        photos_removed += stats["photos_removed"]
        queued += stats["queued_for_cleanup"]

    drained = {"processed": 0, "deleted": 0, "failed": 0}
    if not dry_run:
        drained = retry_storage_cleanup(db, storage)

    return {
        "refused": False,
        "dry_run": dry_run,
        "hours": effective_hours,
        "cutoff": cutoff.isoformat(),
        "purged": purged,
        "skipped_concurrent": skipped,
        "photos_removed": photos_removed,
        "queued_for_cleanup": queued,
        "queue_drained": drained,
    }


def main(argv: list[str] | None = None) -> int:
    """CLI: ``python -m app.purge [--force] [--hours N] [--dry-run]``."""
    parser = argparse.ArgumentParser(
        prog="python -m app.purge",
        description="Purge demo reports older than DEMO_PURGE_AFTER_HOURS "
        "(default 24h). Refuses to run outside DEMO_MODE unless --force.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="run even when DEMO_MODE=false (dangerous outside demo)",
    )
    parser.add_argument(
        "--hours",
        type=int,
        default=None,
        help="override DEMO_PURGE_AFTER_HOURS for this run",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="count candidates without redacting anything",
    )
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    from .db import DatabaseUrlError, SessionLocal

    try:
        db = SessionLocal()
    except DatabaseUrlError:
        print(json.dumps({"refused": "database_url_empty"}))
        return 2
    try:
        stats = purge_expired_demo_data(
            db,
            hours=args.hours,
            force=args.force,
            dry_run=args.dry_run,
        )
    finally:
        db.close()
    print(json.dumps(stats, indent=2, default=str))
    return 2 if stats.get("refused") else 0


if __name__ == "__main__":  # pragma: no cover - exercised in tests via main()
    raise SystemExit(main())
