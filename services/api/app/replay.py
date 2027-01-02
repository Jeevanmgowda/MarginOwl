"""One week of studying, counted from what is stored. No AI writes about it."""

import uuid
from datetime import UTC, date, datetime, timedelta

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from sqlalchemy import func, select

from app.auth import Db, User
from app.mastery import COUNTED, answers_by_concept, get_mastery, weigh
from app.misconceptions import find
from app.models import Card, QuizAttempt, ReadingEvent, Resource, ReviewEvent
from app.planner import KNOWN
from app.routes import TimeZone, time_zone

router = APIRouter(tags=["progress"])
WEEK = timedelta(days=7)
SHOWN = 10


class WeekCounts(BaseModel):
    reviews: int
    recall_attempts: int  # reviews after a delay and without a hint, as on Progress
    recall_successes: int
    cards_added: int
    quizzes: int
    answered: int  # first tries at questions with options
    correct: int
    reading_minutes: int


class WeekReading(BaseModel):
    resource_id: uuid.UUID
    title: str
    pages: int
    minutes: int


class WeekConcept(BaseModel):
    id: uuid.UUID
    name: str
    answered: int
    correct: int


class Missed(BaseModel):
    attempt_id: uuid.UUID
    quiz_id: uuid.UUID
    prompt: str


class Gap(BaseModel):
    id: uuid.UUID
    concept: str


class WeekOut(BaseModel):
    start: date
    end: date  # the last day
    is_now: bool
    counts: WeekCounts
    before: WeekCounts  # the week before, to compare
    reading: list[WeekReading]
    concepts: list[WeekConcept]
    missed: list[Missed]  # first tries that were wrong, latest first
    # As things are now, and not at the end of that week:
    mixups: list[Gap]
    weak: list[Gap]  # concepts with an estimate below the one the study plan rests at
    due: int


@router.get("/progress/week")
def week_replay(user: User, db: Db, tz: TimeZone = "UTC", start: date | None = None) -> WeekOut:
    """The week with the day `start`, from Monday on. This week without it."""
    zone = time_zone(tz)
    today = datetime.now(UTC).astimezone(zone).date()
    day = start or today
    monday = day - timedelta(days=day.weekday())
    first_monday = date(2020, 1, 1) - timedelta(days=date(2020, 1, 1).weekday())
    if monday < first_monday or day > today:
        raise HTTPException(422, "Choose a week that has begun.")

    def bounds(first: date) -> tuple[datetime, datetime]:
        midnight = datetime.min.time()
        return datetime.combine(first, midnight, zone), datetime.combine(first + WEEK, midnight, zone)

    evidence = [
        (concept, [(a, item) for a, item in zip(answers, weigh(answers).items, strict=True) if item.kind in COUNTED])
        for concept, answers in answers_by_concept(db, user.id).values()
    ]

    def counts(first: date) -> WeekCounts:
        since, until = bounds(first)
        reviewed = ReviewEvent.reviewed_at.between(since, until - timedelta(microseconds=1))
        delayed = (ReviewEvent.state_before["state"].as_integer() == 2, ~ReviewEvent.hint_used)
        reviews, attempts, successes = db.execute(
            select(
                func.count(),
                func.count().filter(*delayed),
                func.count().filter(*delayed, ReviewEvent.rating > 1),
            ).where(ReviewEvent.user_id == user.id, reviewed)
        ).one()
        cards = select(func.count()).where(Card.user_id == user.id, Card.created_at >= since, Card.created_at < until)
        quizzes = select(func.count()).where(
            QuizAttempt.user_id == user.id, QuizAttempt.submitted_at >= since, QuizAttempt.submitted_at < until
        )
        seconds = select(func.coalesce(func.sum(ReadingEvent.seconds), 0)).where(
            ReadingEvent.user_id == user.id, ReadingEvent.read_at >= since, ReadingEvent.read_at < until
        )
        tries = [item for _, items in evidence for _, item in items if since <= item.submitted_at < until]
        return WeekCounts(
            reviews=reviews,
            recall_attempts=attempts,
            recall_successes=successes,
            cards_added=db.scalar(cards) or 0,
            quizzes=db.scalar(quizzes) or 0,
            answered=len(tries),
            correct=sum(item.correct for item in tries),
            reading_minutes=(db.scalar(seconds) or 0) // 60,
        )

    since, until = bounds(monday)
    open_for = func.sum(ReadingEvent.seconds)
    read = (
        select(Resource.id, Resource.title, func.count(ReadingEvent.page_number.distinct()), open_for)
        .join(ReadingEvent, ReadingEvent.resource_id == Resource.id)
        .where(ReadingEvent.user_id == user.id, ReadingEvent.read_at >= since, ReadingEvent.read_at < until)
        .group_by(Resource.id)
        .order_by(open_for.desc())
    )
    concepts = []
    missed = []
    for concept, items in evidence:
        tries = [(a, item) for a, item in items if since <= item.submitted_at < until]
        if tries:
            right = sum(item.correct for _, item in tries)
            concepts.append(WeekConcept(id=concept.id, name=concept.name, answered=len(tries), correct=right))
        missed += [a for a, item in tries if not item.correct]
    missed.sort(key=lambda a: a.submitted_at, reverse=True)
    concepts.sort(key=lambda c: (c.correct / c.answered, -c.answered, c.name.casefold()))
    return WeekOut(
        start=monday,
        end=monday + timedelta(days=6),
        is_now=monday <= today < monday + WEEK,
        counts=counts(monday),
        before=counts(monday - WEEK),
        reading=[
            WeekReading(resource_id=i, title=title, pages=pages, minutes=seconds // 60)
            for i, title, pages, seconds in db.execute(read)
        ],
        concepts=concepts,
        missed=[Missed(attempt_id=a.attempt_id, quiz_id=a.quiz_id, prompt=a.prompt) for a in missed[:SHOWN]],
        mixups=[
            Gap(id=f.row.id, concept=f.concept.name)
            for f in find(db, user.id).values()
            if f.status not in ("verified", "dismissed")
        ],
        weak=[
            Gap(id=c.id, concept=c.name)
            for c in get_mastery(user, db).concepts
            if c.estimate is not None and c.estimate < KNOWN
        ],
        due=db.scalar(select(func.count()).where(Card.user_id == user.id, Card.due_at <= func.now())) or 0,
    )
