"""Sign-in and explanations for the browser extension.

It has its own token instead of the website's session, so the student can disconnect it alone. The token opens only the
routes that take `ExtensionUser` or `AnyUser`. Everything else still needs the website's cookie.
"""

import base64
import hashlib
import hmac
import logging
import secrets
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import delete, select

from app import ai, limits
from app import schemas as s
from app.auth import Db, User, current_user
from app.config import get_settings
from app.models import ExtensionSession, Profile
from app.prompts import LANGUAGES, MODES, SELECTION
from app.tutor import reserve_ai, save_usage, sse

log = logging.getLogger(__name__)
router = APIRouter(tags=["extension"])

CODE_LIFE = timedelta(minutes=1)
TOKEN_LIFE = timedelta(days=90)


def digest(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def current_session(request: Request, db: Db) -> ExtensionSession:
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(401, "Connect the extension to MarginOwl first.")
    found = db.scalar(select(ExtensionSession).where(ExtensionSession.token_hash == digest(token)))
    now = datetime.now(UTC)
    if found is None or found.expires_at <= now:
        raise HTTPException(401, "This extension is no longer connected. Connect it again.")
    if found.last_used_at is None or now - found.last_used_at > timedelta(hours=1):
        found.last_used_at = now
        db.commit()
    return found


Connection = Annotated[ExtensionSession, Depends(current_session)]


def extension_user(connection: Connection, db: Db) -> Profile:
    limits.by_student(connection.user_id)
    return db.get_one(Profile, connection.user_id)


def any_user(request: Request, db: Db) -> Profile:
    """The extension, or the student on the website."""
    if "Authorization" in request.headers:
        return extension_user(current_session(request, db), db)
    return current_user(request, db)


ExtensionUser = Annotated[Profile, Depends(extension_user)]
AnyUser = Annotated[Profile, Depends(any_user)]


@router.post("/me/extensions")
def allow_extension(body: s.AllowExtensionIn, user: User, db: Db) -> s.AllowExtensionOut:
    """The student agreed on the website. The code works once, and only with the secret behind `challenge`."""
    if body.extension_id not in get_settings().extension_ids.split(","):
        raise HTTPException(403, "MarginOwl does not know this extension.")
    if body.expected_user_id is not None and body.expected_user_id != user.id:
        raise HTTPException(409, "Your signed-in account changed. Reload this page to confirm again.")
    now = datetime.now(UTC)
    mine = ExtensionSession.user_id == user.id
    db.execute(delete(ExtensionSession).where(mine, ExtensionSession.expires_at <= now))
    code = secrets.token_urlsafe(32)
    db.add(
        ExtensionSession(
            user_id=user.id,
            code_hash=digest(code),
            challenge=body.challenge,
            expires_at=now + CODE_LIFE,
            can_search=True,
        )
    )
    db.commit()
    # Browsers give this address to the extension with that id and to nobody else.
    return s.AllowExtensionOut(redirect=f"https://{body.extension_id}.chromiumapp.org/", code=code)


@router.get("/me/extensions")
def list_extensions(user: User, db: Db) -> list[s.ExtensionOut]:
    connected = select(ExtensionSession).where(
        ExtensionSession.user_id == user.id,
        ExtensionSession.token_hash.is_not(None),
        ExtensionSession.expires_at > datetime.now(UTC),
    )
    return [s.ExtensionOut.model_validate(x) for x in db.scalars(connected.order_by(ExtensionSession.created_at))]


@router.delete("/me/extensions/{connection_id}", status_code=204)
def remove_extension(connection_id: uuid.UUID, user: User, db: Db) -> None:
    mine = delete(ExtensionSession).where(ExtensionSession.id == connection_id, ExtensionSession.user_id == user.id)
    if not db.execute(mine.returning(ExtensionSession.id)).all():
        raise HTTPException(404, "Extension not found")
    db.commit()


@router.post("/extension/token", dependencies=[limits.SignIn])
def exchange_code(body: s.ExtensionCodeIn, db: Db) -> s.ExtensionTokenOut:
    refused = HTTPException(400, "This connection request has expired. Try again.")
    # The lock lets a code be used only once, also by two requests at the same time.
    found = db.scalar(select(ExtensionSession).where(ExtensionSession.code_hash == digest(body.code)).with_for_update())
    if found is None:
        raise refused
    now = datetime.now(UTC)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(body.verifier.encode()).digest()).rstrip(b"=").decode()
    if found.expires_at <= now or not hmac.compare_digest(challenge, found.challenge):
        db.delete(found)
        db.commit()
        raise refused
    token = secrets.token_urlsafe(32)
    found.code_hash, found.token_hash, found.expires_at = None, digest(token), now + TOKEN_LIFE
    db.commit()
    return s.ExtensionTokenOut(token=token)


@router.get("/extension/account")
def extension_account(user: ExtensionUser) -> s.ExtensionAccountOut:
    return s.ExtensionAccountOut(email=user.email, ai=ai.mode())


@router.delete("/extension/connection", status_code=204)
def disconnect(connection: Connection, db: Db) -> None:
    db.delete(connection)
    db.commit()


@router.post(
    "/extension/explain",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/event-stream": {}}, "description": "Events: delta, done, error"}},
)
def explain_selection(body: s.SelectionIn, user: ExtensionUser, db: Db) -> StreamingResponse:
    """Explain text from any web page. It is not stored, and not compared with the student's own documents."""
    if not ai.configured():
        raise HTTPException(409, "Explanations need an AI provider, and none is configured.")
    usage_id = reserve_ai(db, user.id)
    db.commit()
    title, text = (x.replace("</", "< /") for x in (body.title, body.text))
    prompt = "\n\n".join(
        (
            f"Style: {MODES[user.explanation_style]}",
            f"Answer in {LANGUAGES[user.language]}.",
            f"<page_title>{title}</page_title>",
            f"<selected_text>\n{text}\n</selected_text>",
        )
    )

    def events() -> Iterator[str]:
        usage = ai.Usage()
        empty = True
        try:
            for piece in ai.stream_answer(SELECTION, [{"role": "user", "content": prompt}], usage):
                empty = empty and not piece.strip()
                yield sse("delta", piece)
            if empty:
                raise ai.AIError("The AI provider returned an empty answer. Try again.")
            yield sse("done", {})
        except ai.AIError as e:
            yield sse("error", {"message": str(e)})
        except Exception:
            log.exception("Explaining a selection failed")
            yield sse("error", {"message": "Something went wrong while answering. Try again."})
        finally:
            save_usage(usage_id, usage)

    headers = {"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"}
    return StreamingResponse(events(), media_type="text/event-stream", headers=headers)
