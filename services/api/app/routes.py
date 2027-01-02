import hashlib
import json
import logging
import re
import unicodedata
import uuid
from collections import Counter
from datetime import UTC, date, datetime, timedelta, tzinfo
from typing import Annotated
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
import jwt
from fastapi import APIRouter, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.encoders import jsonable_encoder
from sqlalchemy import case, delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, defer

from app import account, ai, convert, limits, ocr, scheduling, storage, worker
from app import schemas as s
from app.auth import (
    ACCESS_COOKIE,
    RECOVERY_COOKIE,
    REFRESH_COOKIE,
    REFRESH_PATH,
    Db,
    User,
    clear_session,
    decode_token,
    delete_auth_user,
    end_session,
    issue_dev_token,
    set_session,
    start_session,
    supabase_auth,
)
from app.config import get_settings
from app.extension import AnyUser
from app.ingest import STUCK_AFTER, WAITING
from app.models import (
    Bookmark,
    Card,
    CardImage,
    Deck,
    ExtensionSession,
    Highlight,
    Profile,
    ReadingEvent,
    Resource,
    ResourcePage,
    ReviewEvent,
    Subject,
    Suggestion,
)
from app.owned import owned
from app.tutor import used_today

log = logging.getLogger(__name__)
router = APIRouter()

MAX_HITS = 100
MAX_PHOTOS = 30


# --- Configuration and session ---


@router.get("/config", tags=["session"])
def app_config() -> s.AppConfigOut:
    c = get_settings()
    return s.AppConfigOut(
        auth_mode=c.auth_mode,
        ai=ai.mode(),
        ai_model=ai.model_name() if ai.configured() else "",
        semantic_search=bool(c.embedding_model and c.embedding_api_key),
        max_upload_bytes=c.max_upload_bytes,
        text_recognition=ocr.available(),
    )


@router.post("/auth/dev", status_code=204, tags=["session"], dependencies=[limits.SignIn])
def dev_sign_in(body: s.DevSignIn, response: Response, db: Db) -> None:
    start_session(db, response, issue_dev_token(body.email.lower()))


def _require_supabase() -> None:
    if get_settings().auth_mode != "supabase":
        raise HTTPException(404)


@router.post("/auth/session", status_code=204, tags=["session"], dependencies=[limits.SignIn])
def sign_in(body: s.Credentials, response: Response, db: Db) -> None:
    _require_supabase()
    data = supabase_auth("token?grant_type=password", {"email": body.email, "password": body.password})
    start_session(db, response, data["access_token"], data["refresh_token"])


@router.post("/auth/signup", tags=["session"], dependencies=[limits.SignIn])
def sign_up(body: s.Credentials, response: Response, db: Db) -> s.SignUpOut:
    _require_supabase()
    data = supabase_auth("signup", {"email": body.email, "password": body.password})
    if "access_token" not in data:
        return s.SignUpOut(signed_in=False)  # the project requires email confirmation
    start_session(db, response, data["access_token"], data["refresh_token"])
    return s.SignUpOut(signed_in=True)


@router.post("/auth/recover", status_code=204, tags=["session"], dependencies=[limits.SignIn])
def request_password_reset(body: s.RecoverIn) -> None:
    """The reply is the same whether or not the account exists."""
    _require_supabase()
    try:
        supabase_auth("recover", {"email": body.email})
    except HTTPException as e:
        if e.status_code >= 500:
            raise
        # Supabase limits how often it emails one account, so passing that on would reveal the account exists.
        log.warning("Password reset email was not sent: %s", e.status_code)


@router.post("/auth/recover/verify", status_code=204, tags=["session"], dependencies=[limits.SignIn])
def verify_password_reset(body: s.RecoveryToken, response: Response) -> None:
    """Trade the emailed link, which works once, for ten minutes in which to choose a password."""
    _require_supabase()
    expired = "This link has expired or was already used. Ask for a new one."
    data = supabase_auth("verify", {"type": "recovery", "token_hash": body.token_hash}, refused=expired)
    response.set_cookie(
        RECOVERY_COOKIE,
        data["access_token"],
        max_age=600,
        httponly=True,
        secure=get_settings().env != "development",
        samesite="strict",
        path=REFRESH_PATH,
    )


@router.put("/auth/password", status_code=204, tags=["session"], dependencies=[limits.SignIn])
def set_new_password(body: s.NewPassword, request: Request, response: Response, db: Db) -> None:
    """Needs the cookie from the emailed link. An ordinary session is not enough to change a password.

    It disconnects every browser extension, because a new password is what people choose after a break-in.
    """
    _require_supabase()
    token = request.cookies.get(RECOVERY_COOKIE)
    if not token:
        raise HTTPException(401, "This link has expired or was already used. Ask for a new one.")
    try:
        user_id = uuid.UUID(decode_token(token)["sub"])
    except (jwt.PyJWTError, KeyError, ValueError) as e:
        raise HTTPException(401, "This link has expired or was already used. Ask for a new one.") from e
    refused = "That password was not accepted. Choose a longer one that you have not used here before."
    supabase_auth("user", {"password": body.password}, method="PUT", token=token, refused=refused)
    db.execute(delete(ExtensionSession).where(ExtensionSession.user_id == user_id))
    db.commit()
    response.delete_cookie(RECOVERY_COOKIE, path=REFRESH_PATH)


@router.post("/auth/refresh", status_code=204, tags=["session"], dependencies=[limits.Refresh])
def refresh(request: Request, response: Response) -> None:
    token = request.cookies.get(REFRESH_COOKIE)
    if get_settings().auth_mode != "supabase" or not token:
        raise HTTPException(401, "Sign in to continue.")
    data = supabase_auth("token?grant_type=refresh_token", {"refresh_token": token})
    set_session(response, data["access_token"], data["refresh_token"])


@router.post("/auth/signout", status_code=204, tags=["session"])
def sign_out(request: Request, response: Response) -> None:
    try:
        limits.refresh_by_address(request)
        end_session(request.cookies.get(ACCESS_COOKIE), request.cookies.get(REFRESH_COOKIE))
    except HTTPException:
        log.warning("Too many requests, so a session was only ended in the browser")  # the cookies go in any case
    clear_session(response)


@router.get("/me", tags=["session"])
def me(user: User) -> s.MeOut:
    return s.MeOut.model_validate(user)


@router.put("/me", tags=["session"])
def update_me(body: s.ProfileIn, user: User, db: Db) -> s.MeOut:
    for name, value in body.model_dump().items():
        setattr(user, name, value)
    user.onboarded_at = user.onboarded_at or datetime.now(UTC)
    db.commit()
    return s.MeOut.model_validate(user)


@router.get("/me/export", tags=["session"], response_class=Response)
def export_account(user: User, db: Db) -> Response:
    data = jsonable_encoder(account.export(db, user))
    headers = {"Content-Disposition": 'attachment; filename="marginowl-export.json"', "Cache-Control": "no-store"}
    return Response(json.dumps(data, ensure_ascii=False, indent=2), media_type="application/json", headers=headers)


@router.delete("/me", status_code=204, tags=["session"])
def delete_account(body: s.DeleteAccount, user: User, db: Db, response: Response) -> None:
    if body.email.strip().lower() != user.email.lower():
        raise HTTPException(422, "That is not the email address of this account.")
    c = get_settings()
    if c.auth_mode == "supabase" and not c.supabase_service_role_key:
        log.error("Account deletion needs MARGINOWL_SUPABASE_SERVICE_ROLE_KEY")
        raise HTTPException(503, "Accounts cannot be deleted on this server yet. Nothing was deleted.")
    db.execute(select(Profile.id).where(Profile.id == user.id).with_for_update())
    keys = list(db.scalars(select(Resource.storage_key).where(Resource.user_id == user.id).with_for_update()))
    # The sign-in account goes last. While it exists the student can sign in and try again.
    db.execute(delete(Profile).where(Profile.id == user.id))
    try:
        for key in keys:
            storage.delete(key)
        if c.auth_mode == "supabase":
            delete_auth_user(user.id)
    except (httpx.HTTPError, OSError) as e:
        db.rollback()
        log.exception("Account deletion failed")
        raise HTTPException(502, "Your account could not be fully deleted. Try again in a moment.") from e
    db.commit()
    clear_session(response)


@router.get("/usage", tags=["session"])
def usage(user: User, db: Db) -> s.UsageOut:
    c = get_settings()
    answers, cards, quizzes = used_today(db, user.id)
    return s.UsageOut(
        ai_responses_today=answers,
        ai_responses_limit=c.daily_ai_responses,
        ai_cards_today=cards,
        ai_cards_limit=c.daily_ai_cards,
        ai_quizzes_today=quizzes,
        ai_quizzes_limit=c.daily_ai_quizzes,
        storage_bytes=storage.used(db, user.id),
        storage_limit=c.max_storage_bytes,
    )


# --- Subjects ---


@router.get("/subjects", tags=["subjects"])
def list_subjects(user: AnyUser, db: Db) -> list[s.SubjectOut]:
    resources = dict(
        db.execute(
            select(Resource.subject_id, func.count()).where(Resource.user_id == user.id).group_by(Resource.subject_id)
        ).all()
    )
    is_due = case((Card.due_at <= func.now(), 1), else_=0)
    cards = {
        subject_id: (total, due)
        for subject_id, total, due in db.execute(
            select(Card.subject_id, func.count(), func.sum(is_due))
            .where(Card.user_id == user.id)
            .group_by(Card.subject_id)
        )
    }
    out = []
    for subject in db.scalars(select(Subject).where(Subject.user_id == user.id).order_by(Subject.created_at)):
        item = s.SubjectOut.model_validate(subject)
        item.resource_count = resources.get(subject.id, 0)
        item.card_count, item.due_count = cards.get(subject.id, (0, 0))
        out.append(item)
    return out


def _save_subject(db: Db, subject: Subject, body: s.SubjectIn) -> s.SubjectOut:
    subject.name, subject.exam_date = body.name, body.exam_date
    db.add(subject)
    try:
        db.commit()
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(409, "You already have a subject with that name.") from e
    return s.SubjectOut.model_validate(subject)


@router.post("/subjects", status_code=201, tags=["subjects"])
def create_subject(body: s.SubjectIn, user: User, db: Db) -> s.SubjectOut:
    return _save_subject(db, Subject(user_id=user.id), body)


@router.put("/subjects/{subject_id}", tags=["subjects"])
def update_subject(subject_id: uuid.UUID, body: s.SubjectIn, user: User, db: Db) -> s.SubjectOut:
    return _save_subject(db, owned(db, Subject, subject_id, user.id), body)


def _delete_files(keys: list[str]) -> None:
    for key in keys:
        try:
            storage.delete(key)
        except Exception:  # the row is already gone, so the user's delete has succeeded
            log.exception("Orphaned file left in storage: %s", key)


@router.delete("/subjects/{subject_id}", status_code=204, tags=["subjects"])
def delete_subject(subject_id: uuid.UUID, user: User, db: Db) -> None:
    subject = owned(db, Subject, subject_id, user.id)
    keys = list(db.scalars(select(Resource.storage_key).where(Resource.subject_id == subject.id).with_for_update()))
    db.delete(subject)
    db.commit()
    _delete_files(keys)


# --- Resources ---


def _resources_out(db: Db, resources: list[Resource]) -> list[s.ResourceOut]:
    """With the number of pages that still wait for text recognition and retry eligibility."""
    partial = [r.id for r in resources if r.status == "partial"]
    waiting = select(ResourcePage.resource_id, func.count()).where(
        ResourcePage.resource_id.in_(partial), ResourcePage.warning == WAITING
    )
    counts = {r: n for r, n in db.execute(waiting.group_by(ResourcePage.resource_id))} if partial else {}
    ocr_ready = bool(partial) and ocr.available()
    warned = (
        set(
            db.scalars(
                select(ResourcePage.resource_id)
                .where(ResourcePage.resource_id.in_(partial), ResourcePage.warning.is_not(None))
                .distinct()
            )
        )
        if ocr_ready
        else set()
    )
    cutoff = datetime.now(UTC) - STUCK_AFTER
    out: list[s.ResourceOut] = []
    for r in resources:
        waiting_pages = counts.get(r.id, 0)
        unreadable = (
            r.status == "partial" and ocr_ready and "recognised from pictures" not in r.status_detail and r.id in warned
        )
        can_retry = (
            r.status == "failed"
            or waiting_pages > 0
            or unreadable
            or (r.status == "partial" and r.status_detail == ENQUEUE_FAILED)
            or (r.status in ("queued", "processing") and r.status_changed_at < cutoff)
        )
        out.append(
            s.ResourceOut.model_validate(r).model_copy(update={"waiting_pages": waiting_pages, "can_retry": can_retry})
        )
    return out


@router.get("/resources", tags=["resources"])
def list_resources(user: User, db: Db, subject_id: uuid.UUID | None = None) -> list[s.ResourceOut]:
    query = select(Resource).where(Resource.user_id == user.id).order_by(Resource.created_at.desc())
    if subject_id:
        query = query.where(Resource.subject_id == subject_id)
    return _resources_out(db, list(db.scalars(query)))


ENQUEUE_FAILED = "The file is saved, but processing could not start. Try again in a minute."


def _enqueue(db: Db, resource: Resource) -> None:
    if not worker.enqueue(resource.id):
        # What was read on an earlier day is still there.
        resource.status = "partial" if resource.page_count else "failed"
        resource.status_detail = ENQUEUE_FAILED
        db.commit()


@router.post("/resources", status_code=201, tags=["resources"])
def upload_resource(
    user: AnyUser, db: Db, subject_id: Annotated[uuid.UUID, Form()], file: Annotated[list[UploadFile], File()]
) -> s.ResourceOut:
    """One document, or several photos that become one."""
    c = get_settings()
    subject = owned(db, Subject, subject_id, user.id)
    if len(file) > MAX_PHOTOS:
        raise HTTPException(413, f"Add up to {MAX_PHOTOS} photos at a time.")
    parts: list[bytes] = []
    for part in file:
        parts.append(part.file.read(c.max_upload_bytes + 1 - sum(map(len, parts))))
    data = b"".join(parts)
    if len(data) > c.max_upload_bytes:
        raise HTTPException(413, f"That file is over the {c.max_upload_bytes // 1024**2} MB limit.")
    digest = hashlib.sha256(data).hexdigest()
    try:
        kinds = {convert.kind_of(part) for part in parts}
        if None in kinds or not kinds:
            raise HTTPException(
                415, "Add a PDF, a Word file (.docx), a presentation (.pptx), or JPEG, PNG or WebP photos."
            )
        if len(parts) > 1 and kinds != {"image"}:
            raise HTTPException(415, "Only photos can be put together into one document.")
        kind = kinds.pop()
        if kind == "image":
            if not ocr.available():
                raise HTTPException(409, "Photos need text recognition, which is not set up on this server.")
            data, kind = convert.photos_to_pdf(parts), "pdf"
    except convert.UnreadableDocument as e:
        raise HTTPException(415, str(e)) from e
    # The lock makes the storage limit hold when several uploads arrive at once.
    db.execute(select(Profile.id).where(Profile.id == user.id).with_for_update())
    if storage.used(db, user.id) + len(data) > c.max_storage_bytes:
        raise HTTPException(413, "This upload would go over your storage limit. Delete a file first.")
    existing = db.scalar(select(Resource).where(Resource.user_id == user.id, Resource.sha256 == digest))
    if existing:
        raise HTTPException(409, f"You already uploaded this file as “{existing.title}”.")

    resource_id = uuid.uuid4()
    title = (file[0].filename or "").replace("\\", "/").rsplit("/", 1)[-1].strip()[:200] or f"Untitled.{kind}"
    resource = Resource(
        id=resource_id,
        user_id=user.id,
        subject_id=subject.id,
        title=title,
        storage_key=f"{user.id}/{resource_id}.{kind}",
        size_bytes=len(data),
        sha256=digest,
    )
    storage.save(resource.storage_key, data)
    try:
        db.add(resource)
        db.commit()
    except Exception:
        db.rollback()
        _delete_files([resource.storage_key])
        raise
    _enqueue(db, resource)
    return _resources_out(db, [resource])[0]


@router.get("/resources/{resource_id}", tags=["resources"])
def get_resource(resource_id: uuid.UUID, user: User, db: Db) -> s.ResourceOut:
    return _resources_out(db, [owned(db, Resource, resource_id, user.id)])[0]


@router.get("/resources/{resource_id}/file", tags=["resources"], response_class=Response)
def get_file(resource_id: uuid.UUID, user: User, db: Db) -> Response:
    resource = owned(db, Resource, resource_id, user.id)
    if not resource.storage_key.endswith(".pdf"):
        raise HTTPException(409, "This document is still being prepared.")
    headers = {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
    }
    return Response(storage.read(resource.storage_key), media_type="application/pdf", headers=headers)


@router.post("/resources/{resource_id}/retry", tags=["resources"])
def retry_resource(resource_id: uuid.UUID, user: User, db: Db) -> s.ResourceOut:
    resource = owned(db, Resource, resource_id, user.id, lock=True)
    if not _resources_out(db, [resource])[0].can_retry:
        raise HTTPException(409, "This file does not need another attempt.")
    resource.status, resource.status_detail, resource.status_changed_at = "queued", "", datetime.now(UTC)
    db.commit()
    _enqueue(db, resource)
    return _resources_out(db, [resource])[0]


@router.put("/resources/{resource_id}/position", status_code=204, tags=["resources"])
def save_position(resource_id: uuid.UUID, body: s.PositionIn, user: User, db: Db) -> None:
    resource = owned(db, Resource, resource_id, user.id)
    resource.last_page = min(body.page, resource.page_count or body.page)
    resource.last_opened_at = datetime.now(UTC)
    db.commit()


@router.post("/resources/{resource_id}/reading", status_code=204, tags=["resources"])
def add_reading_time(resource_id: uuid.UUID, body: s.ReadingIn, user: User, db: Db) -> None:
    resource = owned(db, Resource, resource_id, user.id)
    _check_page(resource, body.page)
    db.add(ReadingEvent(user_id=user.id, resource_id=resource.id, page_number=body.page, seconds=body.seconds))
    db.commit()


@router.get("/resources/{resource_id}/search", tags=["resources"])
def search_resource(
    resource_id: uuid.UUID, user: User, db: Db, q: Annotated[str, Query(min_length=2, max_length=200)]
) -> s.SearchOut:
    """Pages containing the exact words, ignoring case and line breaks."""
    resource = owned(db, Resource, resource_id, user.id)
    wanted = " ".join(unicodedata.normalize("NFKC", q).split())
    if len(wanted) < 2:
        raise HTTPException(422, "Type at least two characters.")
    pattern = re.compile(re.escape(wanted), re.IGNORECASE)
    # shortcut: reads every page of the document, move to a trigram index if searching long books becomes slow
    pages = db.execute(
        select(ResourcePage.page_number, ResourcePage.text)
        .where(ResourcePage.resource_id == resource.id)
        .order_by(ResourcePage.page_number)
    )
    hits = []
    for number, raw in pages:
        text = " ".join(unicodedata.normalize("NFKC", raw).split())
        found = [m.span() for m in pattern.finditer(text)]
        if found:
            start, end = found[0]
            hits.append(
                s.SearchHit(
                    page_number=number,
                    matches=len(found),
                    before=("…" if start > 50 else "") + text[max(0, start - 50) : start],
                    match=text[start:end],
                    after=text[end : end + 70] + ("…" if len(text) > end + 70 else ""),
                )
            )
    return s.SearchOut(total_pages=len(hits), hits=hits[:MAX_HITS])


@router.get("/resources/{resource_id}/marks", tags=["resources"])
def get_marks(resource_id: uuid.UUID, user: User, db: Db) -> s.MarksOut:
    resource = owned(db, Resource, resource_id, user.id)
    bookmarks = select(Bookmark.page_number).where(Bookmark.resource_id == resource.id)
    highlights = select(Highlight).where(Highlight.resource_id == resource.id)
    return s.MarksOut(
        bookmarks=list(db.scalars(bookmarks.order_by(Bookmark.page_number))),
        highlights=[
            s.HighlightOut.model_validate(h)
            for h in db.scalars(highlights.order_by(Highlight.page_number, Highlight.start))
        ],
    )


def _check_page(resource: Resource, page: int) -> None:
    if not 1 <= page <= (resource.page_count or 0):
        raise HTTPException(422, "That page is outside the document.")


@router.put("/resources/{resource_id}/bookmarks/{page}", status_code=204, tags=["resources"])
def add_bookmark(resource_id: uuid.UUID, page: int, user: User, db: Db) -> None:
    resource = owned(db, Resource, resource_id, user.id)
    _check_page(resource, page)
    values = {"resource_id": resource.id, "page_number": page, "user_id": user.id}
    db.execute(insert(Bookmark).values(values).on_conflict_do_nothing())
    db.commit()


@router.delete("/resources/{resource_id}/bookmarks/{page}", status_code=204, tags=["resources"])
def remove_bookmark(resource_id: uuid.UUID, page: int, user: User, db: Db) -> None:
    resource = owned(db, Resource, resource_id, user.id)
    db.execute(delete(Bookmark).where(Bookmark.resource_id == resource.id, Bookmark.page_number == page))
    db.commit()


@router.post("/resources/{resource_id}/highlights", status_code=201, tags=["resources"])
def add_highlight(resource_id: uuid.UUID, body: s.HighlightIn, user: User, db: Db) -> s.HighlightOut:
    # The lock makes a repeated request find the first one's highlight.
    resource = owned(db, Resource, resource_id, user.id, lock=True)
    _check_page(resource, body.page_number)
    values = body.model_dump()
    highlight = db.scalar(select(Highlight).filter_by(resource_id=resource.id, **values))
    if highlight is None:
        highlight = Highlight(user_id=user.id, resource_id=resource.id, **values)
        db.add(highlight)
    db.commit()
    return s.HighlightOut.model_validate(highlight)


@router.delete("/highlights/{highlight_id}", status_code=204, tags=["resources"])
def delete_highlight(highlight_id: uuid.UUID, user: User, db: Db) -> None:
    db.delete(owned(db, Highlight, highlight_id, user.id))
    db.commit()


@router.delete("/resources/{resource_id}", status_code=204, tags=["resources"])
def delete_resource(resource_id: uuid.UUID, user: User, db: Db) -> None:
    # The lock waits for a worker that is just putting a converted file in place.
    resource = owned(db, Resource, resource_id, user.id, lock=True)
    key = resource.storage_key
    db.delete(resource)
    db.commit()
    _delete_files([key])


# --- Flashcards and reviews ---


@router.get("/decks", tags=["cards"])
def list_decks(user: User, db: Db) -> list[s.DeckOut]:
    rows = db.execute(
        select(Deck, func.count(Card.id), func.count(Card.id).filter(Card.due_at <= func.now()))
        .outerjoin(Card, Card.deck_id == Deck.id)
        .where(Deck.user_id == user.id)
        .group_by(Deck.id)
        .order_by(Deck.name)
    )
    return [
        s.DeckOut.model_validate(deck).model_copy(update={"card_count": cards, "due_count": due})
        for deck, cards, due in rows
    ]


def _save_deck(db: Db, deck: Deck) -> s.DeckOut:
    db.add(deck)
    try:
        db.commit()
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(409, "This subject already has a deck with that name.") from e
    return s.DeckOut.model_validate(deck)


@router.post("/decks", status_code=201, tags=["cards"])
def create_deck(body: s.DeckIn, user: User, db: Db) -> s.DeckOut:
    owned(db, Subject, body.subject_id, user.id)
    return _save_deck(db, Deck(user_id=user.id, **body.model_dump()))


@router.put("/decks/{deck_id}", tags=["cards"])
def rename_deck(deck_id: uuid.UUID, body: s.DeckEdit, user: User, db: Db) -> s.DeckOut:
    deck = owned(db, Deck, deck_id, user.id)
    deck.name = body.name
    return _save_deck(db, deck)


@router.delete("/decks/{deck_id}", status_code=204, tags=["cards"])
def delete_deck(deck_id: uuid.UUID, user: User, db: Db) -> None:
    db.delete(owned(db, Deck, deck_id, user.id))  # its cards stay, without a deck
    db.commit()


def check_deck(db: Db, deck_id: uuid.UUID | None, subject_id: uuid.UUID, user_id: uuid.UUID) -> None:
    if deck_id and owned(db, Deck, deck_id, user_id).subject_id != subject_id:
        raise HTTPException(422, "That deck belongs to another subject.")


@router.get("/cards", tags=["cards"])
def list_cards(user: User, db: Db, subject_id: uuid.UUID | None = None) -> list[s.CardOut]:
    query = select(Card).options(defer(Card.fsrs_state)).where(Card.user_id == user.id).order_by(Card.created_at.desc())
    if subject_id:
        query = query.where(Card.subject_id == subject_id)
    return [s.CardOut.model_validate(c) for c in db.scalars(query)]


@router.post("/cards", status_code=201, tags=["cards"])
def create_card(body: s.CardIn, user: AnyUser, db: Db, request: Request) -> s.CardOut:
    if "Authorization" in request.headers and (body.suggestion_id or body.source_resource_id):
        raise HTTPException(403, "The browser extension cannot use documents or suggestions.")
    owned(db, Subject, body.subject_id, user.id)
    check_deck(db, body.deck_id, body.subject_id, user.id)
    values = body.model_dump(exclude={"suggestion_id", "source_title"})
    values["source_url"] = body.source_url or ""
    title = (body.source_title or body.source_url) if body.source_url else ""
    if body.suggestion_id:
        # The lock makes a repeated approval wait, then find the suggestion gone.
        suggestion = owned(db, Suggestion, body.suggestion_id, user.id, lock=True)
        title = suggestion.source_title
        for name in ("source_resource_id", "source_page", "source_quote"):
            values[name] = getattr(suggestion, name)
        db.delete(suggestion)
    elif body.source_resource_id:
        source = owned(db, Resource, body.source_resource_id, user.id)
        if source.page_count and (body.source_page or 1) > source.page_count:
            raise HTTPException(422, "The source page is outside the document.")
        title = source.title
    now = datetime.now(UTC)
    card = Card(
        user_id=user.id,
        **values,
        source_title=title,
        fsrs_state=scheduling.new_state(now),
        due_at=now,
    )
    db.add(card)
    db.commit()
    return s.CardOut.model_validate(card)


@router.put("/cards/{card_id}", tags=["cards"])
def edit_card(card_id: uuid.UUID, body: s.CardEdit, user: User, db: Db) -> s.CardOut:
    card = owned(db, Card, card_id, user.id)
    check_deck(db, body.deck_id, card.subject_id, user.id)
    if (body.kind == "image") != (card.kind == "image"):
        raise HTTPException(422, "A card with a picture cannot change its type.")
    for name, value in body.model_dump().items():
        setattr(card, name, value)
    db.commit()
    return s.CardOut.model_validate(card)


@router.delete("/cards/{card_id}", status_code=204, tags=["cards"])
def delete_card(card_id: uuid.UUID, user: User, db: Db) -> None:
    card = owned(db, Card, card_id, user.id)
    if card.image_id:
        # The lock makes two deletes wait for each other, so that the last one sees that no card is left.
        db.get(CardImage, card.image_id, with_for_update=True)
    db.delete(card)
    db.flush()
    unused = ~select(Card.id).where(Card.image_id == CardImage.id).exists()
    db.execute(delete(CardImage).where(CardImage.id == card.image_id, unused))
    db.commit()


@router.get("/reviews/due", tags=["reviews"])
def due_reviews(user: User, db: Db, subject_id: uuid.UUID | None = None, deck_id: uuid.UUID | None = None) -> s.DueOut:
    now = datetime.now(UTC)
    mine = [Card.user_id == user.id]
    if subject_id:
        mine.append(Card.subject_id == subject_id)
    if deck_id:
        mine.append(Card.deck_id == deck_id)
    due = [*mine, Card.due_at <= now]
    cards = db.scalars(select(Card).where(*due).order_by(Card.due_at, Card.id).limit(50))
    return s.DueOut(
        total=db.scalar(select(func.count()).where(*due)) or 0,
        next_due_at=db.scalar(select(func.min(Card.due_at)).where(*mine, Card.due_at > now)),
        cards=[
            s.DueCardOut(
                **s.CardOut.model_validate(c).model_dump(),
                next_intervals=scheduling.preview(c.fsrs_state, now, user.recall_target),
            )
            for c in cards
        ],
    )


@router.post("/reviews", tags=["reviews"])
def submit_review(body: s.ReviewIn, user: User, db: Db) -> s.ReviewOut:
    # Locking the card first makes a repeated request wait, then find the first one's event.
    card = owned(db, Card, body.card_id, user.id, lock=True)
    earlier = db.scalar(
        select(ReviewEvent).where(ReviewEvent.user_id == user.id, ReviewEvent.operation_id == body.operation_id)
    )
    if earlier:
        if earlier.card_id != card.id:
            raise HTTPException(409, "That operation id was already used for another card.")
        return s.ReviewOut(card_id=card.id, rating=earlier.rating, due_at=card.due_at, duplicate=True)
    now = datetime.now(UTC)
    event = ReviewEvent(
        user_id=user.id,
        card_id=card.id,
        operation_id=body.operation_id,
        rating=body.rating,
        duration_ms=body.duration_ms,
        hint_used=body.hint_used,
        scheduler_version=scheduling.scheduler_version(user.recall_target),
        reviewed_at=max(now - timedelta(milliseconds=body.age_ms), min(card.created_at, now)),
    )
    # Another device may have sent later reviews first. Those are replayed after this one.
    newer = db.scalars(
        select(ReviewEvent).where(ReviewEvent.card_id == card.id, ReviewEvent.reviewed_at >= event.reviewed_at)
    )
    replayed = sorted([event, *newer], key=lambda e: (e.reviewed_at, e.operation_id))
    state = next((e.state_before for e in replayed if e is not event), card.fsrs_state)
    for e in replayed:
        e.state_before = state
        state, card.due_at = scheduling.review(state, e.rating, e.reviewed_at, user.recall_target)
        e.state_after = state
        e.scheduler_version = scheduling.scheduler_version(user.recall_target)
    card.fsrs_state = state
    db.add(event)
    try:
        db.commit()
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(409, "That operation id was already used for another card.") from e
    return s.ReviewOut(card_id=card.id, rating=body.rating, due_at=card.due_at, duplicate=False)


# --- Progress ---

TimeZone = Annotated[str, Query(max_length=64)]


def time_zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, OSError) as e:
        raise HTTPException(422, "Unknown time zone.") from e


def due_by_day(db: Session, user_id: uuid.UUID, zone: tzinfo, now: datetime) -> Counter[date]:
    """How many cards come up on each day of the student. What is due already counts for today."""
    today = now.astimezone(zone).date()
    return Counter(
        # A card due later today cannot be reviewed yet, so it counts for tomorrow.
        today if due <= now else max(due.astimezone(zone).date(), today + timedelta(days=1))
        for due in db.scalars(select(Card.due_at).where(Card.user_id == user_id))
    )


@router.get("/reviews/forecast", tags=["reviews"])
def forecast(user: User, db: Db, tz: TimeZone = "UTC") -> s.ForecastOut:
    zone, now = time_zone(tz), datetime.now(UTC)
    due = due_by_day(db, user.id, zone, now)
    today = now.astimezone(zone).date()
    days = [s.DayCards(day=d, cards=due[d]) for d in (today + timedelta(days=n) for n in range(14))]
    return s.ForecastOut(days=days, later=due.total() - sum(d.cards for d in days))


@router.get("/cards/{card_id}/reviews", tags=["reviews"])
def past_reviews(card_id: uuid.UUID, user: User, db: Db) -> list[s.PastReviewOut]:
    owned(db, Card, card_id, user.id)
    events = select(ReviewEvent).where(ReviewEvent.card_id == card_id).order_by(ReviewEvent.reviewed_at.desc())
    return [
        s.PastReviewOut(reviewed_at=e.reviewed_at, rating=e.rating, hint_used=e.hint_used, due_at=e.state_after["due"])
        for e in db.scalars(events)
    ]


@router.get("/progress", tags=["progress"])
def progress(user: User, db: Db, tz: TimeZone = "UTC") -> s.ProgressOut:
    zone = time_zone(tz)
    today = datetime.now(zone).date()
    days = [today - timedelta(days=n) for n in range(13, -1, -1)]
    mine = ReviewEvent.user_id == user.id
    day = func.date(func.timezone(tz, ReviewEvent.reviewed_at)).label("day")
    since = datetime.combine(days[0], datetime.min.time(), zone)
    counts = dict(
        db.execute(select(day, func.count()).where(mine, ReviewEvent.reviewed_at >= since).group_by(day)).all()
    )
    # State 2 is FSRS "Review": the card came back after a delay, so the rating is evidence of recall.
    # With a hint it says less, so those are left out.
    attempts, successes = db.execute(
        select(func.count(), func.count().filter(ReviewEvent.rating > 1)).where(
            mine, ReviewEvent.state_before["state"].as_integer() == 2, ~ReviewEvent.hint_used
        )
    ).one()
    reviewed = select(ReviewEvent.id).where(ReviewEvent.card_id == Card.id).exists()
    subjects = db.execute(
        select(
            Subject.id,
            Subject.name,
            func.count(Card.id),
            func.count(Card.id).filter(~reviewed),
            func.count(Card.id).filter(Card.due_at <= func.now()),
        )
        .outerjoin(Card, Card.subject_id == Subject.id)
        .where(Subject.user_id == user.id)
        .group_by(Subject.id)
        .order_by(Subject.created_at)
    )
    return s.ProgressOut(
        total_reviews=db.scalar(select(func.count()).where(mine)) or 0,
        reviews_by_day=[s.DayCount(day=d, reviews=counts.get(d, 0)) for d in days],
        recall_attempts=attempts,
        recall_successes=successes,
        subjects=[
            s.SubjectProgress(subject_id=i, name=name, cards=cards, never_reviewed=new, due=due)
            for i, name, cards, new, due in subjects
        ],
    )
