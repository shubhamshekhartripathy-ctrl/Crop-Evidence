"""Officer auth: bcrypt password check + short-lived HS256 JWT (guardrail 3).

* Credentials live ONLY in env (``OFFICER_USERNAME`` / ``OFFICER_PASSWORD_HASH``)
  - nothing secret ever reaches the frontend.
* Tokens are 60-minute ``PyJWT`` HS256 claims ``{sub, role, iat, exp}``.
* ``require_officer`` = any valid token (OFFICER or DEMO_OFFICER);
  ``require_full_officer`` = role OFFICER only (delete/CSV).
* Unknown username still runs a dummy bcrypt check so login timing does not
  reveal whether the account exists (user-enumeration defense).
"""
from __future__ import annotations

import hmac
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt
from fastapi import Depends, Header, HTTPException

from .config import settings

ALGORITHM = "HS256"

# Cost kept low (rounds=4): it is only a timing equaliser for unknown users,
# never a real credential check - real verification uses OFFICER_PASSWORD_HASH.
_DUMMY_HASH = bcrypt.hashpw(b"timing-equaliser", bcrypt.gensalt(rounds=4))


def verify_password(password: str) -> bool:
    stored = settings.officer_password_hash
    if not stored:
        return False
    try:
        return bcrypt.checkpw(password.encode("utf-8"), stored.encode("utf-8"))
    except ValueError:
        return False


def _username_matches(username: str) -> bool:
    return hmac.compare_digest(username.encode("utf-8"), settings.officer_username.encode("utf-8"))


def create_access_token(role: str) -> tuple[str, int]:
    """Returns (token, expires_in_seconds)."""
    now = datetime.now(timezone.utc)
    expires_in = settings.jwt_expiry_minutes * 60
    claims = {
        "sub": settings.officer_username,
        "role": role,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=expires_in)).timestamp()),
    }
    token = jwt.encode(claims, settings.jwt_secret, algorithm=ALGORITHM)
    return token, expires_in


def decode_token(token: str) -> dict:
    try:
        return jwt.decode(token, settings.jwt_secret, algorithms=[ALGORITHM])
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Invalid or expired token")


def _bearer_from(authorization: str | None) -> str | None:
    if authorization and authorization.startswith("Bearer "):
        return authorization[len("Bearer ") :]
    return None


def require_officer(authorization: str | None = Header(default=None)) -> dict:
    """Valid JWT claims or 401. Auth check happens BEFORE any report lookup,
    which is what makes the 410-after-auth rule order well-defined."""
    token = _bearer_from(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    return decode_token(token)


def require_full_officer(claims: dict = Depends(require_officer)) -> dict:
    """Full OFFICER role or 403 (a valid DEMO_OFFICER token lands here)."""
    if claims.get("role") != "OFFICER":
        raise HTTPException(status_code=403, detail="Full officer role required")
    return claims


def full_officer_or_none(authorization: str | None) -> dict | None:
    """Conditional variant for DELETE /reports/{id} (guardrail 4).

    * Authorization header absent  -> None (route falls back to X-Upload-Token)
    * Header present but malformed/invalid -> 401 - NO fallback to the upload
      token (a broken JWT must never degrade into farmer auth)
    * Valid DEMO_OFFICER (or any non-OFFICER role) -> 403
    * Valid OFFICER -> claims
    """
    token = _bearer_from(authorization)
    if token is None:
        if authorization is not None:
            raise HTTPException(status_code=401, detail="Missing bearer token")
        return None
    claims = decode_token(token)  # invalid/expired -> 401
    if claims.get("role") != "OFFICER":
        raise HTTPException(status_code=403, detail="Full officer role required")
    return claims


def check_login(username: str, password: str) -> bool:
    user_ok = _username_matches(username)
    if user_ok:
        return verify_password(password)
    # Unknown user: burn comparable bcrypt time, then fail.
    bcrypt.checkpw(password.encode("utf-8"), _DUMMY_HASH)
    return False
