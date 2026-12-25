"""Wrong ideas that quiz answers point to. Each status is worked out from stored answers. Only a dismissal is stored."""

import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from itertools import groupby
from typing import Literal

from fastapi import APIRouter, HTTPException
from sqlalchemy import delete, exists, select, update
from sqlalchemy.orm import Session

from app import schemas as s
from app.auth import Db, User
from app.mastery import COUNTED, DELAY, Answer, answers_by_concept, weigh
from app.models import Concept, Misconception, Quiz, QuizQuestion, QuizTrap
from app.owned import owned

router = APIRouter(prefix="/learning/misconceptions", tags=["learning"])

CONFIRMED = 2  # different questions on which the wrong idea was chosen
CHECKS = 2  # checks passed since it was last chosen, in different sittings and at least one of them delayed
ORDER: list[s.MisconceptionStatus] = ["confirmed", "practicing", "suspected", "verified", "dismissed"]


@dataclass
class Sighting:
    """An answer to a question on which one of the options holds the wrong idea."""

    answer: Answer
    kind: s.EvidenceKind
    outcome: Literal["chosen", "right", "other", "skipped"]


@dataclass
class Found:
    row: Misconception
    concept: Concept
    sightings: list[Sighting]
    last_seen: datetime  # when the student last finished a quiz on the concept, which showed its answers
    chosen: int = 0
    passed: list[bool] = field(default_factory=list)  # whether each check passed since then was delayed

    def __post_init__(self) -> None:
        counted = [x for x in self.sightings if x.kind in COUNTED]
        for _, sitting in groupby(counted, key=lambda x: x.answer.attempt_id):
            outcomes = [(x.outcome, x.kind) for x in sitting]
            self.chosen += sum(outcome == "chosen" for outcome, _ in outcomes)
            if all(outcome == "right" for outcome, _ in outcomes):
                self.passed.append(outcomes[0][1] == "delayed")
            else:
                self.passed = []

    @property
    def status(self) -> s.MisconceptionStatus:
        if self.row.dismissed_at:
            return "dismissed"
        if len(self.passed) >= CHECKS and any(self.passed):
            return "verified"
        if self.chosen < CONFIRMED:
            return "suspected"
        return "practicing" if self.passed else "confirmed"

    @property
    def source(self) -> Answer | None:
        """The latest answer that chose the wrong idea and whose document still exists."""
        chosen = [x.answer for x in self.sightings if x.outcome == "chosen" and x.answer.resource_id]
        return chosen[-1] if chosen else None


def find(db: Session, user_id: uuid.UUID, concept_id: uuid.UUID | None = None) -> dict[uuid.UUID, Found]:
    """Only those the student has chosen on a first try. Any other could give away a quiz not taken yet."""
    query = (
        select(Misconception, Concept, QuizTrap)
        .join(Concept, Concept.id == Misconception.concept_id)
        .join(QuizTrap, QuizTrap.misconception_id == Misconception.id)
        .where(Misconception.user_id == user_id)
        .order_by(Misconception.created_at)
    )
    if concept_id:
        query = query.where(Concept.id == concept_id)
    rows: dict[uuid.UUID, tuple[Misconception, Concept]] = {}
    traps: dict[uuid.UUID, dict[uuid.UUID, set[int]]] = {}  # the options with each wrong idea, by question
    for row, concept, trap in db.execute(query):
        rows[row.id] = (row, concept)
        traps.setdefault(row.id, {}).setdefault(trap.question_id, set()).add(trap.option)
    if not rows:
        return {}
    answers = {
        of: (given, weigh(given).items) for of, (_, given) in answers_by_concept(db, user_id, concept_id).items()
    }
    out = {}
    for row_id, (row, concept) in rows.items():
        given, items = answers.get(concept.id, ([], []))
        sightings = []
        for a, item in zip(given, items, strict=True):
            options = traps[row_id].get(a.question_id)
            if options is None:
                continue
            outcome: Literal["chosen", "right", "other", "skipped"]
            if a.choice is None:
                outcome = "skipped"
            else:
                outcome = "chosen" if a.choice in options else "right" if a.correct else "other"
            sightings.append(Sighting(a, item.kind, outcome))
        if any(x.outcome == "chosen" and x.kind in COUNTED for x in sightings):
            out[row_id] = Found(row, concept, sightings, given[-1].submitted_at)
    return out


def find_one(db: Session, user_id: uuid.UUID, misconception_id: uuid.UUID) -> Found:
    row = owned(db, Misconception, misconception_id, user_id)
    found = find(db, user_id, row.concept_id).get(row.id)
    if found is None:
        raise HTTPException(404, "Misconception not found")
    return found


def forget_unused(db: Session, user_id: uuid.UUID) -> None:
    """After a quiz is deleted, no wrong idea may stay behind that no question holds any more."""
    held = exists().where(QuizTrap.misconception_id == Misconception.id)
    db.execute(delete(Misconception).where(Misconception.user_id == user_id, ~held))


def join(db: Session, row: Misconception, into: Misconception) -> None:
    """Two wordings of the same idea become one. It only stays dismissed when both were."""
    moved = update(QuizTrap).where(QuizTrap.misconception_id == row.id)
    db.execute(moved.values(misconception_id=into.id))
    into.dismissed_at = into.dismissed_at if row.dismissed_at else None
    db.delete(row)
    db.flush()


def result_of(q: QuizQuestion, choice: int | None, correct: bool | None) -> s.ResultOut:
    return s.ResultOut(
        id=q.id,
        prompt=q.prompt,
        options=q.options,
        choice=choice,
        correct=correct,
        correct_option=q.correct_option,
        answer=q.answer,
        points=[s.PointOut(text=p, met=None) for p in q.rubric],
        concept=q.concept,
        concept_id=q.concept_id,
        explanation=q.explanation,
        source_page=q.source_page,
        source_quote=q.source_quote,
    )


def summary(found: Found) -> s.MisconceptionOut:
    source = found.source
    return s.MisconceptionOut(
        id=found.row.id,
        concept_id=found.concept.id,
        subject_id=found.concept.subject_id,
        concept=found.concept.name,
        belief=found.row.belief,
        status=found.status,
        chosen=found.chosen,
        passed=len(found.passed),
        passed_delayed=any(found.passed),
        checks=CHECKS,
        delayed_from=found.last_seen + DELAY,
        source_resource_id=source.resource_id if source else None,
    )


@router.get("")
def list_misconceptions(user: User, db: Db) -> list[s.MisconceptionOut]:
    found = [summary(x) for x in find(db, user.id).values()]
    return sorted(found, key=lambda m: (ORDER.index(m.status), -m.chosen, m.concept.casefold()))


@router.get("/{misconception_id}")
def get_misconception(misconception_id: uuid.UUID, user: User, db: Db) -> s.MisconceptionDetailOut:
    found = find_one(db, user.id, misconception_id)
    ids = {x.answer.question_id for x in found.sightings}
    questions = {q.id: q for q in db.scalars(select(QuizQuestion).where(QuizQuestion.id.in_(ids)))}
    quizzes = select(Quiz.id, Quiz.source_title).where(Quiz.id.in_({q.quiz_id for q in questions.values()}))
    titles = {quiz_id: title for quiz_id, title in db.execute(quizzes)}
    evidence = []
    for x in reversed(found.sightings):
        question = questions[x.answer.question_id]
        evidence.append(
            s.SightingOut(
                attempt_id=x.answer.attempt_id,
                quiz_id=x.answer.quiz_id,
                submitted_at=x.answer.submitted_at,
                kind=x.kind,
                outcome=x.outcome,
                source_resource_id=x.answer.resource_id,
                source_title=titles[question.quiz_id],
                result=result_of(question, x.answer.choice, x.answer.correct),
            )
        )
    return s.MisconceptionDetailOut(misconception=summary(found), evidence=evidence)


@router.post("/{misconception_id}/join")
def join_misconceptions(misconception_id: uuid.UUID, body: s.JoinIn, user: User, db: Db) -> s.MisconceptionOut:
    found, into = find_one(db, user.id, misconception_id), find_one(db, user.id, body.into)
    if found.row.id == into.row.id or found.concept.id != into.concept.id:
        raise HTTPException(422, "Choose another mix-up about the same concept.")
    join(db, found.row, into.row)
    db.commit()
    return summary(find_one(db, user.id, into.row.id))


@router.put("/{misconception_id}")
def set_dismissed(misconception_id: uuid.UUID, body: s.DismissIn, user: User, db: Db) -> s.MisconceptionOut:
    found = find_one(db, user.id, misconception_id)
    found.row.dismissed_at = datetime.now(UTC) if body.dismissed else None
    db.commit()
    return summary(found)
