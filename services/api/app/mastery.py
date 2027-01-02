"""What quiz answers say about each concept. Worked out on request from stored answers, so the rules can change."""

import uuid
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from functools import lru_cache
from math import exp, lgamma, log

from fastapi import APIRouter, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import schemas as s
from app.auth import Db, User
from app.models import Concept, ConceptNeed, Quiz, QuizAnswer, QuizAttempt, QuizQuestion, Resource, ResourceChunk
from app.owned import owned

router = APIRouter(prefix="/learning", tags=["learning"])

MODEL = "beta-1"  # change this name whenever the rules or numbers below change
NEEDED = 3
DELAY = timedelta(hours=24)
COUNTED: tuple[s.EvidenceKind, ...] = ("first", "delayed")
# Questions with options are graded by comparing. An exam can have them next to written ones, which AI marks.
CHOSEN = QuizQuestion.correct_option.is_not(None)


@dataclass
class Answer:
    quiz_id: uuid.UUID
    attempt_id: uuid.UUID
    submitted_at: datetime
    question_id: uuid.UUID
    prompt: str
    choice: int | None  # empty when it was left out
    correct: bool
    resource_id: uuid.UUID | None


@dataclass
class Evidence:
    items: list[s.EvidenceOut] = field(default_factory=list)
    resource_id: uuid.UUID | None = None

    def count(self, *kinds: str, correct: bool = False) -> int:
        return sum(e.kind in kinds and (e.correct or not correct) for e in self.items)


def weigh(answers: Iterable[Answer]) -> Evidence:
    """Decide what each answer about one concept is worth. The answers must be in the order they were submitted."""
    out = Evidence()
    seen: set[uuid.UUID] = set()
    attempt: uuid.UUID | None = None
    latest: datetime | None = None  # when this attempt was submitted
    before: datetime | None = None  # when the one before it was, which showed this concept's answers
    for a in answers:
        if a.attempt_id != attempt:
            attempt, before, latest = a.attempt_id, latest, a.submitted_at
        kind: s.EvidenceKind
        if a.question_id in seen:
            kind = "repeat"
        elif a.choice is None:
            kind = "skipped"
        else:
            kind = "delayed" if before and a.submitted_at - before >= DELAY else "first"
        seen.add(a.question_id)
        out.resource_id = a.resource_id or out.resource_id
        out.items.append(
            s.EvidenceOut(
                quiz_id=a.quiz_id,
                attempt_id=a.attempt_id,
                submitted_at=a.submitted_at,
                prompt=a.prompt,
                kind=kind,
                correct=a.correct,
            )
        )
    return out


@lru_cache(4096)  # the same few counts come back for every concept
def beta_quantile(p: float, a: int, b: int) -> float:
    """For whole a and b, the Beta distribution is a sum of binomial terms, so no statistics library is needed."""
    n = a + b - 1

    def below(x: float) -> float:
        return sum(
            exp(lgamma(n + 1) - lgamma(j + 1) - lgamma(n - j + 1) + j * log(x) + (n - j) * log(1 - x))
            for j in range(a, n + 1)
        )

    low, high = 0.0, 1.0
    for _ in range(30):
        middle = (low + high) / 2
        low, high = (middle, high) if below(middle) < p else (low, middle)
    return (low + high) / 2


def _summary(concept: Concept, evidence: Evidence) -> s.ConceptOut:
    answered = evidence.count(*COUNTED)
    correct = evidence.count(*COUNTED, correct=True)
    # Beta(1, 1) before any answer. shortcut: lucky guesses count as knowing, model them when real answers show how many
    a, b = 1 + correct, 1 + answered - correct
    enough = answered >= NEEDED
    return s.ConceptOut(
        id=concept.id,
        subject_id=concept.subject_id,
        name=concept.name,
        answered=answered,
        correct=correct,
        skipped=evidence.count("skipped"),
        repeats=evidence.count("repeat"),
        delayed_answered=evidence.count("delayed"),
        delayed_correct=evidence.count("delayed", correct=True),
        estimate=a / (a + b) if enough else None,
        low=beta_quantile(0.1, a, b) if enough else None,
        high=beta_quantile(0.9, a, b) if enough else None,
        delayed_from=evidence.items[-1].submitted_at + DELAY,
        source_resource_id=evidence.resource_id,
    )


def concept_key(name: str) -> str:
    """Only case and spacing are ignored. A looser match could count an answer towards a different idea."""
    return " ".join(name.casefold().split())


def answers_by_concept(
    db: Session, user_id: uuid.UUID, concept_id: uuid.UUID | None = None
) -> dict[uuid.UUID, tuple[Concept, list[Answer]]]:
    """Only concepts with a submitted answer. The name of another one could give away a quiz not taken yet."""
    query = (
        # Columns and not whole rows, because this runs on most screens.
        select(
            Concept,
            QuizAttempt.quiz_id,
            QuizAttempt.id,
            QuizAttempt.submitted_at,
            QuizAnswer.question_id,
            QuizQuestion.prompt,
            QuizAnswer.choice,
            QuizAnswer.correct,
            Quiz.source_resource_id,
        )
        .join(QuizQuestion, QuizQuestion.concept_id == Concept.id)
        .join(QuizAnswer, QuizAnswer.question_id == QuizQuestion.id)
        .join(QuizAttempt, QuizAttempt.id == QuizAnswer.attempt_id)
        .join(Quiz, Quiz.id == QuizAttempt.quiz_id)
        # AI marks written answers. That is an opinion, so it never counts towards an estimate.
        .where(Concept.user_id == user_id, QuizAnswer.user_id == user_id, CHOSEN)
        .order_by(QuizAttempt.submitted_at, QuizAttempt.id, QuizQuestion.position)
    )
    if concept_id:
        query = query.where(Concept.id == concept_id)
    concepts: dict[uuid.UUID, tuple[Concept, list[Answer]]] = {}
    for concept, quiz_id, attempt_id, submitted_at, question_id, prompt, choice, correct, resource_id in db.execute(
        query
    ):
        concepts.setdefault(concept.id, (concept, []))[1].append(
            Answer(
                quiz_id=quiz_id,
                attempt_id=attempt_id,
                submitted_at=submitted_at,
                question_id=question_id,
                prompt=prompt,
                choice=choice,
                correct=bool(correct),
                resource_id=resource_id,
            )
        )
    return concepts


def _evidence(db: Db, user_id: uuid.UUID, concept_id: uuid.UUID | None = None) -> list[tuple[Concept, Evidence]]:
    found = answers_by_concept(db, user_id, concept_id)
    return [(concept, weigh(answers)) for concept, answers in found.values()]


@router.get("/mastery")
def get_mastery(user: User, db: Db) -> s.MasteryOut:
    """Lowest estimate first, then the concepts that do not have one yet."""
    concepts = [_summary(concept, evidence) for concept, evidence in _evidence(db, user.id)]
    concepts.sort(key=lambda c: (c.estimate is None, c.estimate or 0, -c.answered, c.name.casefold()))
    visible = {c.id for c in concepts}
    links = select(ConceptNeed).where(ConceptNeed.user_id == user.id)
    edges = [
        s.MapEdge(prerequisite=row.needs_id, concept=row.concept_id)
        for row in db.scalars(links)
        if row.needs_id in visible and row.concept_id in visible
    ]
    return s.MasteryOut(model=MODEL, needed=NEEDED, concepts=concepts, edges=edges)


@router.get("/concepts/{concept_id}")
def get_concept(concept_id: uuid.UUID, user: User, db: Db) -> s.ConceptDetailOut:
    owned(db, Concept, concept_id, user.id)
    return concept_detail(db, user.id, concept_id)


def concept_detail(db: Session, user_id: uuid.UUID, concept_id: uuid.UUID) -> s.ConceptDetailOut:
    found = _evidence(db, user_id, concept_id)
    if not found:
        raise HTTPException(404, "Concept not found")
    concept, evidence = found[0]
    links = select(ConceptNeed.concept_id, ConceptNeed.needs_id)
    links = links.where(ConceptNeed.user_id == user_id).where(
        (ConceptNeed.concept_id == concept_id) | (ConceptNeed.needs_id == concept_id)
    )
    rows = db.execute(links).all()
    # Only submitted questions may reveal passages. A retake should never duplicate a quote.
    q = QuizQuestion
    chapter = (
        select(ResourceChunk.chapter)
        .where(
            ResourceChunk.resource_id == Resource.id,
            ResourceChunk.user_id == user_id,
            ResourceChunk.page_number == q.source_page,
        )
        .order_by(ResourceChunk.position)
        .limit(1)
        .scalar_subquery()
    )
    sources = (
        select(Resource.id, Resource.title, q.source_page, q.source_quote, chapter)
        .select_from(q)
        .join(Quiz, Quiz.id == q.quiz_id)
        .join(Resource, Resource.id == Quiz.source_resource_id)
        .where(
            q.concept_id == concept_id,
            q.user_id == user_id,
            Quiz.user_id == user_id,
            Resource.user_id == user_id,
            CHOSEN,
            select(QuizAnswer).where(QuizAnswer.question_id == q.id, QuizAnswer.user_id == user_id).exists(),
        )
        .distinct()
        .order_by(Resource.title, q.source_page)
    )
    return s.ConceptDetailOut(
        definition=concept.definition,
        sources=[
            s.ConceptSource(resource_id=rid, title=title, page=page, quote=quote, chapter=section or "")
            for rid, title, page, quote, section in db.execute(sources)
        ],
        model=MODEL,
        needed=NEEDED,
        concept=_summary(concept, evidence),
        evidence=evidence.items[::-1],
        needs=[b for a, b in rows if a == concept_id],
        needed_by=[a for a, b in rows if b == concept_id],
    )
