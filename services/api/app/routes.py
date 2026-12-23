import hashlib
import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, Response, UploadFile
from sqlalchemy import case, func, select
from sqlalchemy.exc import IntegrityError

from app import ai, scheduling, storage, worker
from app import schemas as s
from app.auth import (
    REFRESH_COOKIE,
    Db,
    User,
    clear_session,
    issue_dev_token,
    set_session,
    supabase_auth,
)
from app.config import get_settings
from app.models import Card, Profile, Resource, ReviewEvent, Subject, UsageEvent
from app.owned import owned
from app.tutor import start_of_today

log = logging.getLogger(__name__)
router = APIRouter()

STUCK_AFTER = timedelta(minutes=15)


# --- Configuration and session ---


@router.get("/config", tags=["session"])
def app_config() -> s.AppConfigOut:
    c = get_settings()
    return s.AppConfigOut(
        auth_mode=c.auth_mode,
        ai="none" if c.ai_provider == "none" else "demo" if c.ai_provider == "demo" else "live",
        ai_model=ai.model_name() if ai.configured() else "",
        semantic_search=bool(c.embedding_model and c.embedding_api_key),
        max_upload_bytes=c.max_upload_bytes,
    )


@router.post("/auth/dev", status_code=204, tags=["session"])
def dev_sign_in(body: s.DevSignIn, response: Response) -> None:
    set_session(response, issue_dev_token(body.email.lower()))


def _require_supabase() -> None:
    if get_settings().auth_mode != "supabase":
        raise HTTPException(404)


@router.post("/auth/session", status_code=204, tags=["session"])
def sign_in(body: s.Credentials, response: Response) -> None:
    _require_supabase()
    data = supabase_auth("token?grant_type=password", {"email": body.email, "password": body.password})
    set_session(response, data["access_token"], data["refresh_token"])


@router.post("/auth/signup", tags=["session"])
def sign_up(body: s.Credentials, response: Response) -> s.SignUpOut:
    _require_supabase()
    data = supabase_auth("signup", {"email": body.email, "password": body.password})
    if "access_token" not in data:
        return s.SignUpOut(signed_in=False)  # the project requires email confirmation
    set_session(response, data["access_token"], data["refresh_token"])
    return s.SignUpOut(signed_in=True)


@router.post("/auth/refresh", status_code=204, tags=["session"])
def refresh(request: Request, response: Response) -> None:
    token = request.cookies.get(REFRESH_COOKIE)
    if get_settings().auth_mode != "supabase" or not token:
        raise HTTPException(401, "Sign in to continue.")
    data = supabase_auth("token?grant_type=refresh_token", {"refresh_token": token})
    set_session(response, data["access_token"], data["refresh_token"])


@router.post("/auth/signout", status_code=204, tags=["session"])
def sign_out(response: Response) -> None:
    clear_session(response)


@router.get("/me", tags=["session"])
def me(user: User) -> s.MeOut:
    return s.MeOut.model_validate(user)


@router.get("/usage", tags=["session"])
def usage(user: User, db: Db) -> s.UsageOut:
    c = get_settings()
    used = select(func.count()).where(UsageEvent.user_id == user.id, UsageEvent.created_at >= start_of_today())
    stored = select(func.coalesce(func.sum(Resource.size_bytes), 0)).where(Resource.user_id == user.id)
    return s.UsageOut(
        ai_responses_today=db.scalar(used) or 0,
        ai_responses_limit=c.daily_ai_responses,
        storage_bytes=db.scalar(stored) or 0,
        storage_limit=c.max_storage_bytes,
    )


# --- Subjects ---


@router.get("/subjects", tags=["subjects"])
def list_subjects(user: User, db: Db) -> list[s.SubjectOut]:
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
    keys = list(db.scalars(select(Resource.storage_key).where(Resource.subject_id == subject.id)))
    db.delete(subject)
    db.commit()
    _delete_files(keys)


# --- Resources ---


@router.get("/resources", tags=["resources"])
def list_resources(user: User, db: Db, subject_id: uuid.UUID | None = None) -> list[s.ResourceOut]:
    query = select(Resource).where(Resource.user_id == user.id).order_by(Resource.created_at.desc())
    if subject_id:
        query = query.where(Resource.subject_id == subject_id)
    return [s.ResourceOut.model_validate(r) for r in db.scalars(query)]


def _enqueue(db: Db, resource: Resource) -> None:
    if not worker.enqueue(resource.id):
        resource.status = "failed"
        resource.status_detail = "The file is saved, but processing could not start. Try again in a minute."
        db.commit()


@router.post("/resources", status_code=201, tags=["resources"])
def upload_resource(
    user: User, db: Db, subject_id: Annotated[uuid.UUID, Form()], file: Annotated[UploadFile, File()]
) -> s.ResourceOut:
    c = get_settings()
    subject = owned(db, Subject, subject_id, user.id)
    data = file.file.read(c.max_upload_bytes + 1)
    if len(data) > c.max_upload_bytes:
        raise HTTPException(413, f"That file is over the {c.max_upload_bytes // 1024**2} MB limit.")
    if b"%PDF-" not in data[:1024]:  # the content decides, not the file name or the browser's type
        raise HTTPException(415, "Only PDF files are supported for now.")
    # The lock makes the storage limit hold when several uploads arrive at once.
    db.execute(select(Profile.id).where(Profile.id == user.id).with_for_update())
    stored = db.scalar(select(func.sum(Resource.size_bytes)).where(Resource.user_id == user.id)) or 0
    if stored + len(data) > c.max_storage_bytes:
        raise HTTPException(413, "This upload would go over your storage limit. Delete a file first.")
    digest = hashlib.sha256(data).hexdigest()
    existing = db.scalar(select(Resource).where(Resource.user_id == user.id, Resource.sha256 == digest))
    if existing:
        raise HTTPException(409, f"You already uploaded this file as “{existing.title}”.")

    resource_id = uuid.uuid4()
    title = (file.filename or "").replace("\\", "/").rsplit("/", 1)[-1].strip()[:200] or "Untitled.pdf"
    resource = Resource(
        id=resource_id,
        user_id=user.id,
        subject_id=subject.id,
        title=title,
        storage_key=f"{user.id}/{resource_id}.pdf",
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
    return s.ResourceOut.model_validate(resource)


@router.get("/resources/{resource_id}", tags=["resources"])
def get_resource(resource_id: uuid.UUID, user: User, db: Db) -> s.ResourceOut:
    return s.ResourceOut.model_validate(owned(db, Resource, resource_id, user.id))


@router.get("/resources/{resource_id}/file", tags=["resources"], response_class=Response)
def get_file(resource_id: uuid.UUID, user: User, db: Db) -> Response:
    resource = owned(db, Resource, resource_id, user.id)
    headers = {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
    }
    return Response(storage.read(resource.storage_key), media_type="application/pdf", headers=headers)


@router.post("/resources/{resource_id}/retry", tags=["resources"])
def retry_resource(resource_id: uuid.UUID, user: User, db: Db) -> s.ResourceOut:
    resource = owned(db, Resource, resource_id, user.id, lock=True)
    stuck = resource.status_changed_at < datetime.now(UTC) - STUCK_AFTER
    if resource.status != "failed" and not (resource.status in ("queued", "processing") and stuck):
        raise HTTPException(409, "This file does not need another attempt.")
    resource.status, resource.status_detail, resource.status_changed_at = "queued", "", datetime.now(UTC)
    db.commit()
    _enqueue(db, resource)
    return s.ResourceOut.model_validate(resource)


@router.put("/resources/{resource_id}/position", status_code=204, tags=["resources"])
def save_position(resource_id: uuid.UUID, body: s.PositionIn, user: User, db: Db) -> None:
    resource = owned(db, Resource, resource_id, user.id)
    resource.last_page = min(body.page, resource.page_count or body.page)
    resource.last_opened_at = datetime.now(UTC)
    db.commit()


@router.delete("/resources/{resource_id}", status_code=204, tags=["resources"])
def delete_resource(resource_id: uuid.UUID, user: User, db: Db) -> None:
    resource = owned(db, Resource, resource_id, user.id)
    key = resource.storage_key
    db.delete(resource)
    db.commit()
    _delete_files([key])


# --- Flashcards and reviews ---


@router.get("/cards", tags=["cards"])
def list_cards(user: User, db: Db, subject_id: uuid.UUID | None = None) -> list[s.CardOut]:
    query = select(Card).where(Card.user_id == user.id).order_by(Card.created_at.desc())
    if subject_id:
        query = query.where(Card.subject_id == subject_id)
    return [s.CardOut.model_validate(c) for c in db.scalars(query)]


@router.post("/cards", status_code=201, tags=["cards"])
def create_card(body: s.CardIn, user: User, db: Db) -> s.CardOut:
    owned(db, Subject, body.subject_id, user.id)
    title = ""
    if body.source_resource_id:
        source = owned(db, Resource, body.source_resource_id, user.id)
        if source.page_count and (body.source_page or 1) > source.page_count:
            raise HTTPException(422, "The source page is outside the document.")
        title = source.title
    now = datetime.now(UTC)
    card = Card(
        user_id=user.id,
        **body.model_dump(),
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
    card.front, card.back = body.front, body.back
    db.commit()
    return s.CardOut.model_validate(card)


@router.delete("/cards/{card_id}", status_code=204, tags=["cards"])
def delete_card(card_id: uuid.UUID, user: User, db: Db) -> None:
    db.delete(owned(db, Card, card_id, user.id))
    db.commit()


@router.get("/reviews/due", tags=["reviews"])
def due_reviews(user: User, db: Db, subject_id: uuid.UUID | None = None) -> s.DueOut:
    now = datetime.now(UTC)
    mine = [Card.user_id == user.id]
    if subject_id:
        mine.append(Card.subject_id == subject_id)
    due = [*mine, Card.due_at <= now]
    cards = db.scalars(select(Card).where(*due).order_by(Card.due_at, Card.id).limit(50))
    return s.DueOut(
        total=db.scalar(select(func.count()).where(*due)) or 0,
        next_due_at=db.scalar(select(func.min(Card.due_at)).where(*mine, Card.due_at > now)),
        cards=[
            s.DueCardOut(
                **s.CardOut.model_validate(c).model_dump(),
                next_intervals=scheduling.preview(c.fsrs_state, now),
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
        due = datetime.fromisoformat(earlier.state_after["due"])
        return s.ReviewOut(card_id=card.id, rating=earlier.rating, due_at=due, duplicate=True)
    now = datetime.now(UTC)
    before = card.fsrs_state
    card.fsrs_state, card.due_at = scheduling.review(before, body.rating, now)
    db.add(
        ReviewEvent(
            user_id=user.id,
            card_id=card.id,
            operation_id=body.operation_id,
            rating=body.rating,
            duration_ms=body.duration_ms,
            state_before=before,
            state_after=card.fsrs_state,
            scheduler_version=scheduling.SCHEDULER_VERSION,
            reviewed_at=now,
        )
    )
    try:
        db.commit()
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(409, "That operation id was already used for another card.") from e
    return s.ReviewOut(card_id=card.id, rating=body.rating, due_at=card.due_at, duplicate=False)


# --- Progress ---


@router.get("/progress", tags=["progress"])
def progress(user: User, db: Db, tz: Annotated[str, Query(max_length=64)] = "UTC") -> s.ProgressOut:
    try:
        zone = ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError, OSError) as e:
        raise HTTPException(422, "Unknown time zone.") from e
    today = datetime.now(zone).date()
    days = [today - timedelta(days=n) for n in range(13, -1, -1)]
    mine = ReviewEvent.user_id == user.id
    day = func.date(func.timezone(tz, ReviewEvent.reviewed_at)).label("day")
    since = datetime.combine(days[0], datetime.min.time(), zone)
    counts = dict(
        db.execute(select(day, func.count()).where(mine, ReviewEvent.reviewed_at >= since).group_by(day)).all()
    )
    # State 2 is FSRS "Review": the card came back after a delay, so the rating is evidence of recall.
    attempts, successes = db.execute(
        select(func.count(), func.count().filter(ReviewEvent.rating > 1)).where(
            mine, ReviewEvent.state_before["state"].as_integer() == 2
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
