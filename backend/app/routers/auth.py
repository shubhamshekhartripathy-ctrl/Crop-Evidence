"""Officer auth endpoints (guardrail 3).

POST /auth/login        -> OFFICER JWT (bcrypt check, rate-limited)
POST /auth/demo-login   -> DEMO_OFFICER JWT, ONLY when settings.demo_mode
                           is true; 404 otherwise (the route exists but is
                           invisible outside demo deployments).
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from ..auth import check_login, create_access_token
from ..config import settings
from ..ratelimit import rate_limit
from ..schemas import LoginIn, TokenOut

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


@router.post("/login", response_model=TokenOut)
def login(body: LoginIn, _limit: None = Depends(rate_limit("auth"))) -> TokenOut:
    if not check_login(body.username, body.password):
        raise HTTPException(status_code=401, detail="Invalid username or password")
    token, expires_in = create_access_token(role="OFFICER")
    return TokenOut(access_token=token, role="OFFICER", expires_in=expires_in)


@router.post("/demo-login", response_model=TokenOut)
def demo_login(_limit: None = Depends(rate_limit("auth"))) -> TokenOut:
    if not settings.demo_mode:
        # Not "403 forbidden" - outside demo mode the capability does not exist.
        raise HTTPException(status_code=404, detail="Demo login is not available")
    token, expires_in = create_access_token(role="DEMO_OFFICER")
    return TokenOut(access_token=token, role="DEMO_OFFICER", expires_in=expires_in)
