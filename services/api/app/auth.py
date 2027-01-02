import logging
import uuid
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Annotated, Any

import httpx
import jwt
from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app import limits
from app.config import get_settings
from app.db import MAX_SESSIONS, get_db
from app.models import Profile

log = logging.getLogger(__name__)

ACCESS_COOKIE = "mo_access"
REFRESH_COOKIE = "mo_refresh"
RECOVERY_COOKIE = "mo_recovery"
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


def supabase_auth(
    path: str,
    body: dict[str, str] | None = None,
    *,
    method: str = "POST",
    token: str = "",
    refused: str = "That email and password did not work.",
) -> dict[str, Any]:
    """Call Supabase Auth. `refused` is what the student sees when Supabase turns the request down."""
    s = get_settings()
    try:
        headers = {"apikey": s.supabase_anon_key} | ({"Authorization": f"Bearer {token}"} if token else {})
        r = httpx.request(method, f"{s.supabase_url}/auth/v1/{path}", json=body, headers=headers, timeout=15)
    except httpx.HTTPError as e:
        raise HTTPException(502, "The sign-in service is unreachable. Try again shortly.") from e
    if r.status_code == 429:
        raise HTTPException(429, "Too many attempts. Wait a minute and try again.")
    if r.status_code >= 500:
        raise HTTPException(502, "The sign-in service had a problem. Try again shortly.")
    if r.is_error:
        raise HTTPException(401, refused)
    return r.json() if r.content else {}


def delete_auth_user(user_id: uuid.UUID) -> None:
    s = get_settings()
    key = s.supabase_service_role_key
    headers = {"apikey": key, "Authorization": f"Bearer {key}"}
    r = httpx.request("DELETE", f"{s.supabase_url}/auth/v1/admin/users/{user_id}", headers=headers, timeout=15)
    if r.status_code != 404:  # already gone, for example on a second attempt
        r.raise_for_status()


def start_session(db: Session, response: Response, access: str, refresh: str | None = None) -> None:
    """Sign in. Only this creates a profile, so an old token cannot bring a deleted account back."""
    try:
        claims = decode_token(access)
    except jwt.PyJWTError as e:
        log.exception("The token just issued was not accepted. Check the sign-in settings.")
        raise HTTPException(502, "The sign-in service had a problem. Try again shortly.") from e
    values = {"id": uuid.UUID(claims["sub"]), "email": claims.get("email", "")}
    db.execute(insert(Profile).values(values).on_conflict_do_nothing())
    db.commit()
    set_session(response, access, refresh)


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


def end_session(token: str | None, refresh_token: str | None = None) -> None:
    """Without this a copied refresh token would go on working after signing out."""
    if get_settings().auth_mode != "supabase" or not (token or refresh_token):
        return
    try:
        if token:
            try:
                decode_token(token)  # only for our own sessions, so that nobody can make us call Supabase without one
                supabase_auth("logout?scope=local", token=token)
                return
            except jwt.ExpiredSignatureError:
                if not refresh_token:
                    raise
            except HTTPException as e:
                if e.status_code != 401 or not refresh_token:
                    raise
        if refresh_token:
            data = supabase_auth("token?grant_type=refresh_token", {"refresh_token": refresh_token})
            if fresh := data.get("access_token"):
                supabase_auth("logout?scope=local", token=fresh)
    except (jwt.PyJWTError, HTTPException) as e:
        log.warning("The session could not be ended at the sign-in service: %s", type(e).__name__)


def clear_session(response: Response) -> None:
    response.delete_cookie(ACCESS_COOKIE)
    response.delete_cookie(REFRESH_COOKIE, path=REFRESH_PATH)


Db = Annotated[Session, Depends(get_db, scope="function", max_concurrency=MAX_SESSIONS)]


def current_user(request: Request, db: Db) -> Profile:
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
        raise HTTPException(401, "Sign in to continue.")
    limits.by_student(profile.id)
    return profile


User = Annotated[Profile, Depends(current_user)]
