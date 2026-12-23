"""Client IP for the in-process rate limiter.

The live API sits behind Cloudflare and Render. ``request.client.host`` is
the proxy, so every farmer would share one bucket. Header order, first
usable address wins:

1. ``CF-Connecting-IP`` (Cloudflare overwrites this)
2. ``True-Client-IP``
3. ``X-Forwarded-For`` only when both of the above are absent: the right-most
   valid non-private, non-loopback address, else the last valid address
4. ``request.client.host``

Every candidate is stripped and parsed with ``ipaddress.ip_address``. An
invalid token is skipped. It is never used as a bucket key.
"""
from __future__ import annotations

import ipaddress

from starlette.requests import Request


def _parse_ip(value: str | None) -> str | None:
    if value is None:
        return None
    token = value.strip()
    if token.startswith("[") and token.endswith("]"):
        token = token[1:-1]
    if not token:
        return None
    try:
        return str(ipaddress.ip_address(token))
    except ValueError:
        return None


def _is_public(ip: str) -> bool:
    addr = ipaddress.ip_address(ip)
    return not (addr.is_private or addr.is_loopback)


def _xff_choice(header: str | None) -> str | None:
    if not header:
        return None
    valid: list[str] = []
    for part in header.split(","):
        parsed = _parse_ip(part)
        if parsed is not None:
            valid.append(parsed)
    if not valid:
        return None
    for ip in reversed(valid):
        if _is_public(ip):
            return ip
    return valid[-1]


def client_ip(request: Request) -> str:
    """Rate-limit bucket key. See module docstring for header order."""
    cf = _parse_ip(request.headers.get("cf-connecting-ip"))
    if cf is not None:
        return cf
    true_client = _parse_ip(request.headers.get("true-client-ip"))
    if true_client is not None:
        return true_client
    forwarded = _xff_choice(request.headers.get("x-forwarded-for"))
    if forwarded is not None:
        return forwarded
    if request.client and request.client.host:
        return request.client.host
    return "unknown"
