import uuid
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Annotated, Any

import httpx
import jwt
from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import Profile

ACCESS_COOKIE = "mo_access"
REFRESH_COOKIE = "mo_refresh"
REFRESH_PATH = "/api/v1/auth"
DEV_ISSUER = "marginowl-dev"
AUDIENCE = "authenticated"


@lru_cache
def _jwks() -> jwt.PyJWKClient:
    return jwt.PyJWKClient(f"{get_settings().supabase_url}/auth/v1/.well-known/jwks.json")


def decode_token(token: str) -> dict[str, Any]:
    s = get_settings()
    options: Any = {"require": ["exp", "sub", "aud", "iss"]}
    if s.auth_mode == "dev":
        return jwt.decode(token, s.dev_auth_secret, ["HS256"], audience=AUDIENCE, issuer=DEV_ISSUER, options=options)
    issuer = f"{s.supabase_url}/auth/v1"
    # The accepted algorithm comes from our configuration, never from the token header alone.
    if s.supabase_jwt_secret:
        return jwt.decode(token, s.supabase_jwt_secret, ["HS256"], audience=AUDIENCE, issuer=issuer, options=options)
    key = _jwks().get_signing_key_from_jwt(token).key
    return jwt.decode(token, key, ["ES256", "RS256"], audience=AUDIENCE, issuer=issuer, options=options)


def issue_dev_token(email: str) -> str:
    s = get_settings()
    if s.auth_mode != "dev" or s.env != "development":
        raise HTTPException(404)
    claims = {
        "sub": str(uuid.uuid5(uuid.NAMESPACE_URL, f"marginowl-dev:{email}")),
        "email": email,
        "iss": DEV_ISSUER,
        "aud": AUDIENCE,
        "exp": datetime.now(UTC) + timedelta(days=7),
    }
    return jwt.encode(claims, s.dev_auth_secret, "HS256")


def supabase_auth(path: str, body: dict[str, str]) -> dict[str, Any]:
    s = get_settings()
    try:
        r = httpx.post(
            f"{s.supabase_url}/auth/v1/{path}", json=body, headers={"apikey": s.supabase_anon_key}, timeout=15
        )
    except httpx.HTTPError as e:
        raise HTTPException(502, "The sign-in service is unreachable. Try again shortly.") from e
    if r.status_code == 429:
        raise HTTPException(429, "Too many attempts. Wait a minute and try again.")
    if r.status_code >= 500:
        raise HTTPException(502, "The sign-in service had a problem. Try again shortly.")
    if r.is_error:
        raise HTTPException(401, "That email and password did not work.")
    return r.json()


def set_session(response: Response, access: str, refresh: str | None = None) -> None:
    secure = get_settings().env != "development"
    week = 7 * 24 * 3600
    response.set_cookie(ACCESS_COOKIE, access, max_age=week, httponly=True, secure=secure, samesite="lax")
    if refresh:
        response.set_cookie(
            REFRESH_COOKIE,
            refresh,
            max_age=4 * week,
            httponly=True,
            secure=secure,
            samesite="lax",
            path=REFRESH_PATH,
        )


def clear_session(response: Response) -> None:
    response.delete_cookie(ACCESS_COOKIE)
    response.delete_cookie(REFRESH_COOKIE, path=REFRESH_PATH)


def current_user(request: Request, db: Annotated[Session, Depends(get_db)]) -> Profile:
    token = request.cookies.get(ACCESS_COOKIE)
    if not token:
        raise HTTPException(401, "Sign in to continue.")
    try:
        claims = decode_token(token)
        user_id = uuid.UUID(claims["sub"])
    except (jwt.PyJWTError, ValueError) as e:
        raise HTTPException(401, "Your session has ended. Sign in again.") from e
    profile = db.get(Profile, user_id)
    if profile is None:
        # Two first requests can arrive together, so let the database settle who inserts.
        db.execute(insert(Profile).values(id=user_id, email=claims.get("email", "")).on_conflict_do_nothing())
        db.commit()
        profile = db.get_one(Profile, user_id)
    return profile


User = Annotated[Profile, Depends(current_user)]
Db = Annotated[Session, Depends(get_db)]
