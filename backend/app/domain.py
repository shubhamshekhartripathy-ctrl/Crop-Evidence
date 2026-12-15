"""Domain logic: the computed 72-hour reporting window.

RULE (spec section 4): this state is **computed, never stored in the DB**.
Server uses UTC now; the offline client computes with the device clock and
labels it "Based on device clock".

Why computed: `intimated_at` can be PATCHed later, so any stored status would
go stale. One pure function is trivially testable and impossible to desync.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

DEADLINE_HOURS = 72


class Window72h:
    NOT_APPLICABLE = "NOT_APPLICABLE"      # uninsured relief claim
    REPORTED_IN_TIME = "REPORTED_IN_TIME"  # intimated within 72h
    REPORTED_LATE = "REPORTED_LATE"        # intimated after 72h
    STILL_OPEN = "STILL_OPEN"              # no intimation yet, window running
    PASSED = "PASSED"                      # no intimation, window over


def _aware(dt: datetime) -> datetime:
    """SQLite returns naive datetimes for tz columns; normalise to UTC.

    This also keeps receipt serialisation deterministic: the same instant must
    render identically whether it just came from Python (aware) or from a
    SQLite round-trip (naive) - the spec requires repeat submits to return the
    exact same receipt.
    """
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


# Public alias: routes normalise DB datetimes through this before comparing.
to_utc = _aware


def compute_72h_status(
    claim_type: str,
    damage_observed_at: datetime,
    intimated_at: datetime | None,
    now_utc: datetime,
) -> str:
    """Return one of the Window72h codes. Pure function - inject `now_utc`."""
    if claim_type == "UNINSURED_RELIEF":
        return Window72h.NOT_APPLICABLE

    damage = _aware(damage_observed_at)
    now = _aware(now_utc)
    deadline = damage + timedelta(hours=DEADLINE_HOURS)

    if intimated_at is not None:
        return (
            Window72h.REPORTED_IN_TIME
            if _aware(intimated_at) <= deadline
            else Window72h.REPORTED_LATE
        )
    return Window72h.STILL_OPEN if now <= deadline else Window72h.PASSED
