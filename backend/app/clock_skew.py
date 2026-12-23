"""Client/server clock skew from the ``X-Client-Time`` header.

A missing or unparseable header is ignored. It must never fail the request.
The value is not part of the creation payload, so a later retry with a
different header cannot change ``payload_hash`` or return 409.
"""
from __future__ import annotations

from datetime import datetime, timezone


def parse_client_time(value: str | None) -> datetime | None:
    """UTC instant, or None when the header is absent or not ISO-8601."""
    if value is None:
        return None
    raw = value.strip()
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def skew_ms(now: datetime, client_time: datetime | None) -> int | None:
    """Server UTC minus the client send time, in milliseconds.

    Positive means the phone is behind. A multi-year skew (reset clock) is
    stored as-is; the column is BIGINT so it cannot overflow.
    """
    if client_time is None:
        return None
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    delta = now.astimezone(timezone.utc) - client_time
    return int(delta.total_seconds() * 1000)
