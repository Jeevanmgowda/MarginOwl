"""What AI costs, and stopping it. An admin sees amounts and email addresses, and nothing that a student wrote."""

import logging
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert

from app import ai
from app.auth import Db, User
from app.config import get_settings
from app.models import AiControl, Profile, Resource, UsageEvent
from app.tutor import start_of_today, token_ceiling

log = logging.getLogger(__name__)
DAYS = 14
LISTED = 100


def admin(user: User) -> Profile:
    if not user.is_admin:
        raise HTTPException(404)  # as if there were no such page
    return user


Admin = Annotated[Profile, Depends(admin)]
router = APIRouter(prefix="/admin", tags=["admin"])


class AdminDay(BaseModel):
    day: date  # UTC, like the daily limits
    answers: int
    cards: int
    quizzes: int
    pages: int  # of text recognition
    tokens: int


class AdminStudent(BaseModel):
    id: uuid.UUID
    email: str
    tokens: int  # this month
    requests: int
    last_used: datetime | None
    ai_blocked: bool


class AdminOut(BaseModel):
    provider: str
    model: str
    paused: bool
    tokens: int  # this month
    ceiling: int
    default_ceiling: int
    monthly_token_ceiling: int | None = None
    cost: float | None  # an estimate for this month, in the currency of the prices. Empty without prices
    days: list[AdminDay]
    students: int
    top: list[AdminStudent]  # the most tokens this month, and those who are blocked. Or those that were searched for
    documents: dict[str, int]  # by status


class AdminAiIn(BaseModel):
    paused: bool
    monthly_token_ceiling: Annotated[int, Field(ge=0, le=10**12)] | None


class AdminStudentIn(BaseModel):
    ai_blocked: bool


@router.get("/usage")
def admin_usage(_: Admin, db: Db, email: Annotated[str, Query(max_length=320)] = "") -> AdminOut:
    """`email` finds students by a part of their address, also those without any use."""
    s = get_settings()
    today = start_of_today()
    month = UsageEvent.created_at >= today.replace(day=1)
    used = UsageEvent.input_tokens + UsageEvent.output_tokens
    into, out = db.execute(
        select(
            func.coalesce(func.sum(UsageEvent.input_tokens), 0), func.coalesce(func.sum(UsageEvent.output_tokens), 0)
        ).where(month)
    ).one()
    day = func.date(func.timezone("UTC", UsageEvent.created_at))
    first = today - timedelta(days=DAYS - 1)
    by_day = {
        row.day: row
        for row in db.execute(
            select(
                day.label("day"),
                func.count().filter(UsageEvent.kind == "answer").label("answers"),
                func.coalesce(func.sum(UsageEvent.card_count).filter(UsageEvent.kind == "cards"), 0).label("cards"),
                func.count().filter(UsageEvent.kind == "quiz").label("quizzes"),
                func.count().filter(UsageEvent.kind == "ocr").label("pages"),
                func.coalesce(func.sum(used), 0).label("tokens"),
            )
            .where(UsageEvent.created_at >= first)
            .group_by(day)
        )
    }
    days = []
    for n in range(DAYS):
        at = (first + timedelta(days=n)).date()
        row = by_day.get(at)
        days.append(
            AdminDay(
                day=at,
                answers=row.answers if row else 0,
                cards=row.cards if row else 0,
                quizzes=row.quizzes if row else 0,
                pages=row.pages if row else 0,
                tokens=row.tokens if row else 0,
            )
        )
    spent = func.coalesce(func.sum(used), 0)
    students = db.execute(
        select(Profile, spent, func.count(UsageEvent.id), func.max(UsageEvent.created_at))
        .outerjoin(UsageEvent, (UsageEvent.user_id == Profile.id) & month & (UsageEvent.kind != "ocr"))
        .group_by(Profile.id)
        .having(
            Profile.email.icontains(email.strip(), autoescape=True)
            if email.strip()
            else (func.count(UsageEvent.id) > 0) | Profile.ai_blocked
        )
        .order_by(Profile.ai_blocked.desc(), spent.desc(), func.max(UsageEvent.created_at).desc().nulls_last())
        .limit(LISTED)
    )
    control = db.get(AiControl, 1)
    statuses = db.execute(select(Resource.status, func.count()).group_by(Resource.status))
    priced = s.ai_input_price or s.ai_output_price
    return AdminOut(
        provider=s.ai_provider,
        model=ai.model_name() if ai.configured() else "",
        paused=bool(control and control.paused),
        tokens=into + out,
        ceiling=token_ceiling(control),
        default_ceiling=s.monthly_token_ceiling,
        monthly_token_ceiling=control.monthly_token_ceiling if control else None,
        cost=round((into * s.ai_input_price + out * s.ai_output_price) / 1_000_000, 2) if priced else None,
        days=days,
        students=db.scalar(select(func.count()).select_from(Profile)) or 0,
        top=[
            AdminStudent(
                id=p.id, email=p.email, tokens=tokens, requests=requests, last_used=last, ai_blocked=p.ai_blocked
            )
            for p, tokens, requests, last in students
        ],
        documents={status: n for status, n in statuses},
    )


@router.put("/ai", status_code=204)
def control_ai(body: AdminAiIn, user: Admin, db: Db) -> None:
    values = body.model_dump()
    row = insert(AiControl).values(id=1, **values)
    db.execute(row.on_conflict_do_update(index_elements=["id"], set_=values))
    db.commit()
    log.warning("Admin %s set AI controls: %s", user.id, values)


@router.put("/students/{student_id}", status_code=204)
def control_student(student_id: uuid.UUID, body: AdminStudentIn, user: Admin, db: Db) -> None:
    student = db.get(Profile, student_id)
    if student is None:
        raise HTTPException(404, "Student not found")
    student.ai_blocked = body.ai_blocked
    db.commit()
    log.warning("Admin %s set ai_blocked=%s for %s at %s", user.id, body.ai_blocked, student_id, datetime.now(UTC))
