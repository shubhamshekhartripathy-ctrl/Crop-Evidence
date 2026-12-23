"""Sliding-window in-memory rate limiter (guardrail 9).

Right-sized for the single-process Render/demo deployment: no Redis, no
external state. Windows are per (scope, client-ip) over the last 60 s.
Unit tests bypass it by default (``RATE_LIMIT_ENABLED=false`` in conftest);
one dedicated test flips the flag on to prove the 429 path.
"""
from __future__ import annotations

import threading
import time
from collections import deque

from fastapi import HTTPException, Request

from .client_ip import client_ip
from .config import settings


class SlidingWindowLimiter:
    """Thread-safe sliding window: evict timestamps older than the window,
    reject when the remaining count is already at the limit."""

    def __init__(self) -> None:
        self._hits: dict[tuple[str, str], deque[float]] = {}
        self._lock = threading.Lock()

    def check(self, scope: str, key: str, limit: int, window_s: int = 60) -> None:
        if not settings.rate_limit_enabled:
            return
        now = time.monotonic()
        with self._lock:
            bucket = self._hits.setdefault((scope, key), deque())
            while bucket and bucket[0] <= now - window_s:
                bucket.popleft()
            if len(bucket) >= limit:
                retry_after = int(bucket[0] + window_s - now) + 1
                raise HTTPException(
                    status_code=429,
                    detail="Too many requests; slow down",
                    headers={"Retry-After": str(retry_after)},
                )
            bucket.append(now)

    def reset(self) -> None:
        """Drop every bucket. Tests call this so cases do not share state."""
        with self._lock:
            self._hits.clear()


limiter = SlidingWindowLimiter()


def rate_limit(scope: str):
    """FastAPI dependency factory: scope "auth" or "write" (reads are free -
    the dashboard must stay usable under any limit that protects writes)."""
    if scope not in ("auth", "write"):
        raise ValueError(f"unknown rate-limit scope: {scope!r}")

    def dependency(request: Request) -> None:
        limit = (
            settings.rate_limit_auth_per_min
            if scope == "auth"
            else settings.rate_limit_write_per_min
        )
        limiter.check(scope, client_ip(request), limit)

    return dependency
