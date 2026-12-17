"""Request-ID middleware: correlate logs with client-visible ids (guardrail 9).

* Accepts a client-supplied ``X-Request-ID`` when it looks safe
  (1-64 chars of [A-Za-z0-9._-]), otherwise generates a uuid4 hex.
* Echoes the id on the response so a farmer/officer bug report can be
  matched to exactly one server log line.
* One structured line per request: request_id, method, path, status, ms.
"""
from __future__ import annotations

import logging
import re
import time
import uuid

from fastapi import Request

logger = logging.getLogger("crop.request")

_SAFE_ID = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


async def request_id_middleware(request: Request, call_next):
    rid = request.headers.get("X-Request-ID")
    if not rid or not _SAFE_ID.match(rid):
        rid = uuid.uuid4().hex
    request.state.request_id = rid

    started = time.perf_counter()
    response = await call_next(request)
    duration_ms = (time.perf_counter() - started) * 1000

    response.headers["X-Request-ID"] = rid
    logger.info(
        "request_id=%s method=%s path=%s status=%s duration_ms=%.1f",
        rid,
        request.method,
        request.url.path,
        response.status_code,
        duration_ms,
    )
    return response
