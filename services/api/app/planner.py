"""What to study on which day. Worked out on request from stored evidence, so it follows every quiz and review.

Only the student's own choices are stored. No AI is involved, and the same data always gives the same plan.
"""

import uuid
from collections import Counter
from collections.abc import Callable
from dataclasses import asdict, dataclass, field, replace
from datetime import UTC, date, datetime, timedelta, tzinfo
from math import ceil
from statistics import median

from fastapi import APIRouter, HTTPException
from sqlalchemy import delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app import ai
from app import schemas as s
from app.auth import Db, User
from app.config import get_settings
from app.mastery import CHOSEN, COUNTED, DELAY, NEEDED, Answer, weigh
from app.misconceptions import ORDER, find
from app.models import (
    ConceptNeed,
    PlanDay,
    PlanTopic,
    PlanWeekday,
    Profile,
    Quiz,
    QuizAnswer,
    QuizAttempt,
    QuizQuestion,
    QuizTrap,
    ReadingEvent,
    Resource,
    ResourceChunk,
    ReviewEvent,
    Subject,
)
from app.owned import owned
from app.routes import TimeZone, due_by_day, time_zone
from app.tutor import used_today

router = APIRouter(prefix="/plan", tags=["plan"])

SHOWN_DAYS = 7
HORIZON = 60  # days looked ahead to see whether everything fits before an exam
QUESTIONS = 5
FEWEST = 3  # the questions of a follow-up on a mix-up, and the least that any session gets
READING_MINUTES = 15  # for any chapter, until the student's own pace is known
SHORTEST_READ, LONGEST_READ = 5, 60  # minutes. A longer chapter takes more than one session
ENOUGH_REVIEWS, ENOUGH_QUIZZES, ENOUGH_PAGES = 30, 5, 20  # before the student's own pace is used
LEAFED = 5  # seconds. A page that was open for less was not read
KNOWN = 0.75  # from this estimate on, a topic with a later check rests
REST = timedelta(days=14)
READ_AGAIN = timedelta(days=7)
URGENT_DAYS = 30
IMPORTANCE = {"low": 0.0, "normal": 0.5, "high": 1.0}


@dataclass(frozen=True)
class Pace:
    """Whole numbers, so that rounding never makes a day longer than it is."""

    card_seconds: int = 30
    question_minutes: int = 2
    page_seconds: int = 0
    cards_measured: bool = False
    questions_measured: bool = False
    pages_measured: bool = False

    @property
    def shortest(self) -> int:
        return FEWEST * self.question_minutes

    def reading(self, pages: int) -> int:
        if not self.pages_measured:
            return READING_MINUTES
        return min(LONGEST_READ, max(SHORTEST_READ, ceil(pages * self.page_seconds / 60)))

    def cards_in(self, minutes: int) -> int:
        return minutes * 60 // self.card_seconds

    def minutes_for(self, cards: int) -> int:
        return ceil(cards * self.card_seconds / 60)


def measure_pace(db: Session, user_id: uuid.UUID) -> Pace:
    """The middle value of the latest reviews and quizzes. A break in between hardly changes it."""
    reviews = select(ReviewEvent.duration_ms).where(
        ReviewEvent.user_id == user_id, ReviewEvent.duration_ms.is_not(None)
    )
    cards = [ms / 1000 for ms in db.scalars(reviews.order_by(ReviewEvent.reviewed_at.desc()).limit(200)) if ms]
    given = func.count().filter(or_(QuizAnswer.choice.is_not(None), QuizAnswer.text != ""))
    attempts = (
        select(QuizAttempt.started_at, QuizAttempt.submitted_at, given)
        .join(QuizAnswer, QuizAnswer.attempt_id == QuizAttempt.id)
        .join(Quiz, Quiz.id == QuizAttempt.quiz_id)
        # Writing takes longer, and the plan only makes multiple-choice quizzes.
        .where(QuizAttempt.user_id == user_id, QuizAttempt.started_at.is_not(None), Quiz.kind == "multiple_choice")
        .group_by(QuizAttempt.id)
        .order_by(QuizAttempt.submitted_at.desc())
        .limit(20)
    )
    quizzes = [(end - start).total_seconds() / 60 / n for start, end, n in db.execute(attempts) if n and start]
    open_for = func.sum(ReadingEvent.seconds)
    read = (
        select(open_for)
        .where(ReadingEvent.user_id == user_id)
        # By day as well, because reading a page again is not reading it more slowly.
        .group_by(ReadingEvent.resource_id, ReadingEvent.page_number, func.date(ReadingEvent.read_at))
        .having(open_for >= LEAFED)
        .order_by(func.max(ReadingEvent.read_at).desc())
        .limit(200)
    )
    pages = list(db.scalars(read))
    pace = Pace()
    if len(pages) >= ENOUGH_PAGES:
        pace = replace(pace, page_seconds=min(600, ceil(median(pages))), pages_measured=True)
    if len(cards) >= ENOUGH_REVIEWS:
        pace = replace(pace, card_seconds=min(120, max(5, ceil(median(cards)))), cards_measured=True)
    if len(quizzes) >= ENOUGH_QUIZZES:
        pace = replace(pace, question_minutes=min(5, max(1, ceil(median(quizzes)))), questions_measured=True)
    return pace


@dataclass(eq=False)  # two topics can point at each other in `after`
class Topic:
    out: s.PlanTopicOut
    kind: s.TaskKind = "test"
    ready: date = date.min
    gap: float = 0.5  # 1 minus the estimate, which is a half before any answer
    mixup: float = 0.0
    misconception_id: uuid.UUID | None = None
    quiz_id: uuid.UUID | None = None  # made and not taken yet
    quiz_questions: int = 0
    limited: bool = False  # the quiz limit, and not the time, kept it out of the last day tried
    answers: list[Answer] = field(default_factory=list)
    concepts: set[uuid.UUID] = field(default_factory=set)
    after: list["Topic"] = field(default_factory=list)  # weak topics that this one builds on
    pace: Pace = Pace()

    @property
    def least(self) -> int:
        return max(self.pace.shortest, self.quiz_questions * self.pace.question_minutes)

    @property
    def reading(self) -> int:
        return self.pace.reading(self.out.last_page - self.out.first_page + 1)

    @property
    def study(self) -> int:
        """Reading, and with AI the quiz after it. Shorter when the day has less room."""
        return self.reading + QUESTIONS * self.pace.question_minutes

    @property
    def makes_quiz(self) -> bool:
        return self.kind != "read" and self.quiz_id is None

    def minutes(self, room: int) -> int:
        """How long a session takes in this room, or 0 when it does not fit."""
        if room < self.least:
            return 0
        if self.kind == "check" or (self.kind == "test" and self.quiz_id):
            return self.least
        if self.kind == "test":
            return min(QUESTIONS, room // self.pace.question_minutes) * self.pace.question_minutes
        return max(self.least, min(self.study, room))

    def score(self, day: date) -> float:
        exam, last = self.out.exam_date, self.out.last_answered_on
        urgency = max(0.0, 1 - (exam - day).days / URGENT_DAYS) if exam else 0.0
        review = min(1.0, (day - last) / REST) if last else 0.0
        importance = IMPORTANCE[self.out.importance]
        return 0.30 * self.gap + 0.25 * urgency + 0.20 * review + 0.15 * importance + 0.10 * self.mixup


@dataclass
class Schedule:
    days: list[s.PlanDayOut] = field(default_factory=list)
    left_out: list[s.LeftOutOut] = field(default_factory=list)


def schedule(
    topics: list[Topic],
    cards: Counter[date],
    today: date,
    minutes: Callable[[date], int],
    used: int,
    quizzes: tuple[int, int],
    pace: Pace = Pace(),  # noqa: B008, it cannot be changed
    usual: Callable[[date], int] | None = None,
) -> Schedule:
    """Fill each day without going over its minutes. `quizzes` is how many can be made today and on other days."""
    plan = Schedule()
    waiting: list[Topic] = []
    for t in topics:
        exam = t.out.exam_date
        if t.out.importance == "skip":
            plan.left_out.append(s.LeftOutOut(topic=t.out, reason="skipped"))
        elif exam and exam <= today:
            plan.left_out.append(s.LeftOutOut(topic=t.out, reason="exam_passed"))
        elif exam and t.ready >= exam:
            if t.ready == t.out.moved_to:
                plan.left_out.append(s.LeftOutOut(topic=t.out, reason="moved_past_exam"))
            # Otherwise it was studied, and is not due again before the exam.
        else:
            waiting.append(t)

    exams = [t.out.exam_date for t in waiting if t.out.exam_date]
    ahead = min(HORIZON, max([SHOWN_DAYS, *((e - today).days for e in exams)]))
    backlog = 0
    for n in range(ahead):
        day = today + timedelta(days=n)
        total = minutes(day)
        spent = used if n == 0 else 0
        room = max(0, total - spent)
        quota = quizzes[0 if n == 0 else 1]
        backlog += cards[day]

        open_now = [t for t in waiting if t.ready <= day and (not t.out.exam_date or day < t.out.exam_date)]
        # A topic the student moved to this day comes first. The sort keeps the order of equal ones.
        rank = _ranks(open_now, day)
        open_now.sort(key=lambda t: (t.out.moved_to != day, -rank[id(t)]))
        runnable = [t for t in open_now if t.minutes(room) and (not t.makes_quiz or quota)]
        least = runnable[0].least if runnable else 0
        # Cards may take half the day while topics wait, or a large backlog would push out everything else. On a short
        # day they take less, so that one session still fits.
        most = min(room // 2, room - least) if runnable else room
        for_cards = min(backlog, pace.cards_in(most))
        room -= pace.minutes_for(for_cards)
        tasks = []
        for t in open_now:
            length = t.minutes(room)
            t.limited = length > 0 and t.makes_quiz and not quota
            if not length or t.limited:
                continue
            quota -= t.makes_quiz
            room -= length
            waiting.remove(t)
            tasks.append(
                s.PlanTaskOut(
                    kind=t.kind,
                    minutes=length,
                    questions=min(QUESTIONS, length // pace.question_minutes),
                    topic=t.out,
                    misconception_id=t.misconception_id,
                    quiz_id=t.quiz_id,
                )
            )
        more = min(backlog - for_cards, pace.cards_in(room))
        if for_cards + more:
            backlog -= for_cards + more
            length = pace.minutes_for(for_cards + more)
            tasks.insert(0, s.PlanTaskOut(kind="review", minutes=length, cards=for_cards + more))
        if n < SHOWN_DAYS:
            plan.days.append(
                s.PlanDayOut(day=day, minutes=total, usual=(usual or minutes)(day), used=spent, tasks=tasks)
            )
        else:
            plan.left_out += [s.LeftOutOut(topic=task.topic, reason="later") for task in tasks if task.topic]

    end = today + timedelta(days=ahead)
    for t in waiting:
        if t.out.exam_date and t.out.exam_date <= end:
            need = max(t.least, t.minutes(t.study))
            plan.left_out.append(
                s.LeftOutOut(topic=t.out, reason="quiz_limit" if t.limited else "no_room", minutes=need)
            )
        else:
            plan.left_out.append(s.LeftOutOut(topic=t.out, reason="later"))
    return plan


def _ranks(topics: list[Topic], day: date) -> dict[int, float]:
    """Scores, with each weak topic just above the ones that build on it.

    It only changes the order and never holds a topic back, because two chapters can each build on the other.
    """
    rank = {id(t): t.score(day) for t in topics}
    for _ in range(len(topics)):  # long enough for any chain, and stops on cycles or once stable
        changed = False
        for t in topics:
            for first in t.after:
                if id(first) in rank and first.out.moved_to != day:
                    wanted = rank[id(t)] + 0.001
                    if wanted > rank[id(first)]:
                        rank[id(first)] = wanted
                        changed = True
        if not changed:
            break
    return rank


def _chapters(db: Session, user_id: uuid.UUID) -> dict[uuid.UUID, list[s.PlanTopicOut]]:
    """The topics of each readable document, by first page. A document without chapters is one topic."""
    first = func.min(ResourceChunk.page_number)
    query = (
        select(Resource, Subject, ResourceChunk.chapter, first, func.max(ResourceChunk.page_number))
        .join(Subject, Subject.id == Resource.subject_id)
        .join(ResourceChunk, ResourceChunk.resource_id == Resource.id)
        .where(Resource.user_id == user_id, Resource.status.in_(["ready", "partial"]))
        .group_by(Resource.id, Subject.id, ResourceChunk.chapter)
        .order_by(Resource.created_at, Resource.id, first)
    )
    found: dict[uuid.UUID, list[s.PlanTopicOut]] = {}
    for resource, subject, chapter, start, end in db.execute(query):
        found.setdefault(resource.id, []).append(
            s.PlanTopicOut(
                resource_id=resource.id,
                resource_title=resource.title,
                subject_id=subject.id,
                subject=subject.name,
                exam_date=subject.exam_date,
                chapter=chapter,
                first_page=start,
                last_page=end,
            )
        )
    # Pages before the first chapter are a title and contents, not something to study.
    return {r: [t for t in topics if t.chapter] or topics for r, topics in found.items()}


def _estimate(answered: int, correct: int) -> float:
    return (1 + correct) / (2 + answered)  # as in mastery.py


def _load(db: Session, user_id: uuid.UUID, usual: int, pace: Pace, now: datetime, zone: tzinfo) -> list[Topic]:
    today = now.astimezone(zone).date()
    by_resource = {r: [Topic(t, pace=pace) for t in topics] for r, topics in _chapters(db, user_id).items()}
    topics = [t for found in by_resource.values() for t in found]

    def topic_at(resource_id: uuid.UUID | None, page: int) -> Topic | None:
        at = [t for t in by_resource.get(resource_id, []) if t.out.first_page <= page] if resource_id else []
        return at[-1] if at else None

    pages: dict[uuid.UUID, int] = {}
    answers = (
        select(
            QuizAttempt.quiz_id,
            QuizAttempt.id,
            QuizAttempt.submitted_at,
            QuizQuestion.id,
            QuizQuestion.prompt,
            QuizQuestion.source_page,
            QuizQuestion.concept_id,
            QuizAnswer.choice,
            QuizAnswer.correct,
            Quiz.source_resource_id,
        )
        .join(QuizAttempt, QuizAttempt.id == QuizAnswer.attempt_id)
        .join(QuizQuestion, QuizQuestion.id == QuizAnswer.question_id)
        .join(Quiz, Quiz.id == QuizAttempt.quiz_id)
        .where(QuizAnswer.user_id == user_id, CHOSEN)
        .order_by(QuizAttempt.submitted_at, QuizAttempt.id, QuizQuestion.position)
    )
    for quiz, attempt, at, question, prompt, page, concept, chosen, right, resource_id in db.execute(answers):
        pages[question] = page
        if topic := topic_at(resource_id, page):
            if concept:
                topic.concepts.add(concept)
            topic.answers.append(
                Answer(
                    quiz_id=quiz,
                    attempt_id=attempt,
                    submitted_at=at,
                    question_id=question,
                    prompt=prompt,
                    choice=chosen,
                    correct=bool(right),
                    resource_id=resource_id,
                )
            )

    # A quiz that was made and never taken is offered again, instead of writing and counting another one.
    untaken = (
        select(
            Quiz.id,
            Quiz.source_resource_id,
            func.min(QuizQuestion.source_page),
            func.max(QuizQuestion.source_page),
            func.count(),
        )
        .join(QuizQuestion, QuizQuestion.quiz_id == Quiz.id)
        .where(
            Quiz.user_id == user_id,
            Quiz.kind == "multiple_choice",
            ~select(QuizAttempt.id).where(QuizAttempt.quiz_id == Quiz.id).exists(),
        )
        .group_by(Quiz.id)
        .having(func.count() * pace.question_minutes <= usual)  # a longer one would never fit
        .order_by(Quiz.created_at)
    )
    sizes: dict[uuid.UUID, int] = {}
    for quiz_id, resource_id, start, end, size in db.execute(untaken):
        sizes[quiz_id] = size
        topic = topic_at(resource_id, start)
        if topic and topic is topic_at(resource_id, end):
            topic.quiz_id, topic.quiz_questions = quiz_id, size

    choices = {(c.resource_id, c.chapter): c for c in db.scalars(select(PlanTopic).where(PlanTopic.user_id == user_id))}
    writes = ai.configured()
    for t in topics:
        evidence = weigh(t.answers)
        answered, correct = evidence.count(*COUNTED), evidence.count(*COUNTED, correct=True)
        t.out.answered, t.out.correct = answered, correct
        t.gap = 1 - _estimate(answered, correct)
        if evidence.items:
            last = evidence.items[-1].submitted_at
            t.out.last_answered_on = last.astimezone(zone).date()
            rests = 1 - t.gap >= KNOWN and evidence.count("delayed") > 0
            t.ready = (last + (REST if rests else DELAY)).astimezone(zone).date()
            if answered >= NEEDED and 1 - t.gap < KNOWN:
                t.kind = "study"
        if choice := choices.get((t.out.resource_id, t.out.chapter)):
            t.out.importance = choice.importance  # type: ignore[assignment]
            t.out.moved_to, t.out.done_on = choice.moved_to, choice.done_on
        if not writes and t.quiz_id is None:
            t.kind = "read"
            if t.out.done_on:
                again = date.max if date.max - t.out.done_on < READ_AGAIN else t.out.done_on + READ_AGAIN
                t.ready = max(t.ready, again)

    needs = select(ConceptNeed.concept_id, ConceptNeed.needs_id).where(ConceptNeed.user_id == user_id)
    for concept_id, needs_id in db.execute(needs):
        weak = [t for t in topics if needs_id in t.concepts and 1 - t.gap < KNOWN]
        for t in topics:
            if concept_id in t.concepts:
                t.after += [first for first in weak if first is not t and first not in t.after]
    for t in topics:
        for first in t.after:
            first.out.first_for.append(t.out.chapter or t.out.resource_title)

    if writes:
        held = [f for f in find(db, user_id).values() if f.status not in ("verified", "dismissed")]
        traps = (
            select(QuizQuestion.quiz_id, QuizTrap.misconception_id, func.count(QuizQuestion.id.distinct()))
            .join(QuizTrap, QuizTrap.question_id == QuizQuestion.id)
            .where(QuizQuestion.quiz_id.in_(sizes))
            .group_by(QuizQuestion.quiz_id, QuizTrap.misconception_id)
        )
        # A follow-up quiz not taken yet: every one of its questions checks the same mix-up.
        follow_ups = {m: quiz_id for quiz_id, m, size in db.execute(traps) if size == sizes[quiz_id]}
        # The most certain one is set last, so it is the one that stays.
        for f in sorted(held, key=lambda f: -ORDER.index(f.status)):
            if f.source and (topic := topic_at(f.source.resource_id, pages[f.source.question_id])):
                due = f.last_seen + DELAY
                topic.kind, topic.misconception_id = "check", f.row.id
                topic.quiz_id = follow_ups.get(f.row.id)
                topic.quiz_questions = sizes[topic.quiz_id] if topic.quiz_id else 0
                topic.mixup = 0.5 if f.status == "suspected" else 1.0
                topic.ready = due.astimezone(zone).date()
                if due > now:  # the check only counts as the later one after a full day
                    topic.ready = max(topic.ready, today + timedelta(days=1))

    for t in topics:
        # A move counts until its day is over or the topic has been studied.
        moved, studied = t.out.moved_to, max(t.out.last_answered_on or date.min, t.out.done_on or date.min)
        if moved and (moved < today or studied >= moved):
            t.out.moved_to = None
        elif moved:
            t.ready = max(moved, t.ready) if t.kind == "check" else moved
    return topics


def _used_minutes(
    db: Session, user_id: uuid.UUID, since: datetime, topics: list[Topic], minutes: int, pace: Pace
) -> int:
    """A rough count of what was done today, with the same times the plan uses."""
    reviews = select(func.count()).where(ReviewEvent.user_id == user_id, ReviewEvent.reviewed_at >= since)
    answers = (
        select(func.count())
        .select_from(QuizAnswer)
        .join(QuizAttempt, QuizAttempt.id == QuizAnswer.attempt_id)
        .where(
            QuizAnswer.user_id == user_id,
            or_(QuizAnswer.choice.is_not(None), QuizAnswer.text != ""),
            QuizAttempt.submitted_at >= since,
        )
    )
    reading = 0
    for t in topics:
        if t.out.done_on == since.date():
            reading += min(t.study, minutes)
        elif t.answers and t.answers[-1].submitted_at >= since:
            before = weigh(a for a in t.answers if a.submitted_at < since)
            answered, correct = before.count(*COUNTED), before.count(*COUNTED, correct=True)
            if (
                answered >= NEEDED and _estimate(answered, correct) < KNOWN
            ):  # it was planned with reading before the quiz
                reading += t.reading
    cards = pace.minutes_for(db.scalar(reviews) or 0)
    return cards + (db.scalar(answers) or 0) * pace.question_minutes + reading


def build(db: Session, user: Profile, zone: tzinfo, now: datetime) -> s.PlanOut:
    today = now.astimezone(zone).date()
    normal = user.daily_minutes
    pace = measure_pace(db, user.id)
    shown = s.PaceOut(**asdict(pace))
    if normal is None:
        return s.PlanOut(minutes=None, shortest=pace.shortest, pace=shown, days=[], left_out=[])
    weekly = {w.weekday: w.minutes for w in db.scalars(select(PlanWeekday).where(PlanWeekday.user_id == user.id))}
    changed = {d.day: d.minutes for d in db.scalars(select(PlanDay).where(PlanDay.user_id == user.id))}

    def usual(day: date) -> int:
        return weekly.get(day.weekday(), normal)

    def minutes(day: date) -> int:
        return changed.get(day, usual(day))

    most = max(minutes(today + timedelta(days=n)) for n in range(HORIZON))
    topics = _load(db, user.id, most, pace, now, zone)
    since = datetime.combine(today, datetime.min.time(), zone)
    used = _used_minutes(db, user.id, since, topics, minutes(today), pace)
    # An untaken quiz only helps if it fits on an eligible day; otherwise a shorter new one can be scheduled instead.
    writes = ai.configured()
    for t in topics:
        if t.quiz_id and t.out.exam_date:
            end = min(t.out.exam_date, today + timedelta(days=HORIZON))
            days = (today + timedelta(days=i) for i in range(max(0, (end - today).days)))
            room = (max(0, minutes(d) - (used if d == today else 0)) for d in days if d >= t.ready)
            best = max([0, *room])
            if t.quiz_questions * pace.question_minutes > best:
                t.quiz_id, t.quiz_questions = None, 0
                if not writes:
                    t.kind = "read"
                    if t.out.done_on and not t.out.moved_to:
                        again = date.max if date.max - t.out.done_on < READ_AGAIN else t.out.done_on + READ_AGAIN
                        t.ready = max(t.ready, again)
    cards = due_by_day(db, user.id, zone, now)
    limit = get_settings().daily_ai_quizzes
    plan = schedule(
        topics,
        cards,
        today,
        minutes,
        used,
        (max(0, limit - used_today(db, user.id)[2]), limit),
        pace,
        usual,
    )
    return s.PlanOut(minutes=normal, shortest=pace.shortest, pace=shown, days=plan.days, left_out=plan.left_out)


@router.get("")
def get_plan(user: User, db: Db, tz: TimeZone = "UTC") -> s.PlanOut:
    return build(db, user, time_zone(tz), datetime.now(UTC))


@router.put("/topics", status_code=204)
def change_topic(body: s.PlanTopicIn, user: User, db: Db) -> None:
    resource = owned(db, Resource, body.resource_id, user.id)
    chunk = select(ResourceChunk.id).where(
        ResourceChunk.resource_id == resource.id, ResourceChunk.chapter == body.chapter
    )
    if db.scalar(chunk.limit(1)) is None:
        raise HTTPException(404, "Topic not found")
    values = body.model_dump(exclude={"resource_id", "chapter"})
    row = insert(PlanTopic).values(resource_id=resource.id, chapter=body.chapter, user_id=user.id, **values)
    db.execute(row.on_conflict_do_update(index_elements=["resource_id", "chapter"], set_=values))
    db.commit()


@router.put("/days/{day}", status_code=204)
def change_day(day: date, body: s.PlanDayIn, user: User, db: Db) -> None:
    """Other minutes for one day, such as 0 for a day off, or for its weekday in every week. Empty means as usual."""
    # A change for every week replaces the one for this day, or it would not show here.
    if body.minutes is None or body.every_week:
        db.execute(delete(PlanDay).where(PlanDay.user_id == user.id, PlanDay.day == day))
    table, key = (PlanWeekday, {"weekday": day.weekday()}) if body.every_week else (PlanDay, {"day": day})
    if body.minutes is not None:
        row = insert(table).values(user_id=user.id, minutes=body.minutes, **key)
        db.execute(row.on_conflict_do_update(index_elements=["user_id", *key], set_={"minutes": body.minutes}))
    elif body.every_week:
        db.execute(delete(PlanWeekday).where(PlanWeekday.user_id == user.id, PlanWeekday.weekday == day.weekday()))
    db.commit()
