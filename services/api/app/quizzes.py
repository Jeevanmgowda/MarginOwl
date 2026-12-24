"""Quizzes written by AI from a student's own document. The server grades them by comparing options, without AI."""

import random
import re
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import StringConstraints
from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert

from app import ai
from app import schemas as s
from app.auth import Db, User
from app.config import get_settings
from app.misconceptions import Found, find, find_one, forget_unused, result_of
from app.models import (
    Concept,
    Misconception,
    Profile,
    Quiz,
    QuizAnswer,
    QuizAttempt,
    QuizQuestion,
    QuizTrap,
    Resource,
    UsageEvent,
)
from app.owned import owned
from app.prompts import FOLLOW_UP, LANGUAGES, QUIZ
from app.retrieval import pick_quote
from app.suggestions import WrittenCard, find_passages, parse_items, same_question
from app.tutor import passages_block, reserve_ai, used_today

router = APIRouter(tags=["quizzes"])
LISTED_PROMPTS = 60
LISTED_CONCEPTS = 100
LISTED_MISTAKES = 30
FOLLOW_UP_QUESTIONS = 3


LABEL = re.compile(r"M\d+")


class WrittenQuestion(WrittenCard):
    kind: Literal["multiple_choice"] = "multiple_choice"
    concept: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""
    explanation: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""
    mistakes: list[str | None] | None = None  # one for each wrong choice, but a bad list must not cost the question


def concept_key(name: str) -> str:
    """Only case and spacing are ignored. A looser match could count an answer towards a different idea."""
    return " ".join(name.casefold().split())


def _concept_ids(db: Db, user_id: uuid.UUID, subject_id: uuid.UUID, names: list[str]) -> dict[str, uuid.UUID]:
    """The id of each named concept by its key. New ones are created, also when two quizzes are saved at once."""
    keyed = {concept_key(n): " ".join(n.split()) for n in names if n.strip()}
    if not keyed:
        return {}
    rows = [
        {"id": uuid.uuid4(), "user_id": user_id, "subject_id": subject_id, "name": keyed[key], "key": key}
        for key in sorted(keyed)
    ]
    db.execute(insert(Concept).values(rows).on_conflict_do_nothing(index_elements=["subject_id", "key"]))
    found = select(Concept.key, Concept.id).where(Concept.subject_id == subject_id, Concept.key.in_(keyed))
    return {key: concept_id for key, concept_id in db.execute(found)}


def _save_traps(db: Db, questions: list[QuizQuestion], wrong: list[dict[int, str]], known: dict[str, Found]) -> None:
    """Link each wrong option to the idea behind it. `wrong` has the ideas or labels of each question by option."""
    if known:  # the student may have deleted some during the slow call
        ids = [f.row.id for f in known.values()]
        left = set(db.scalars(select(Misconception.id).where(Misconception.id.in_(ids))))
        known = {label: f for label, f in known.items() if f.row.id in left}
    for q, ideas in zip(questions, wrong, strict=True):
        if q.concept_id is None:
            continue
        for option, idea in ideas.items():
            if LABEL.fullmatch(idea):
                # An idea about another concept would let this answer change something unrelated.
                if idea not in known or known[idea].concept.id != q.concept_id:
                    continue
                misconception_id = known[idea].row.id
            else:
                row = {"id": uuid.uuid4(), "user_id": q.user_id, "concept_id": q.concept_id}
                key = concept_key(idea)
                new = insert(Misconception).values(**row, belief=idea, key=key)
                db.execute(new.on_conflict_do_nothing(index_elements=["concept_id", "key"]))
                same = select(Misconception.id).where(
                    Misconception.concept_id == q.concept_id, Misconception.key == key
                )
                misconception_id = db.scalars(same).one()
            db.add(QuizTrap(question_id=q.id, option=option, user_id=q.user_id, misconception_id=misconception_id))


def _ideas(item: WrittenQuestion, options: list[str]) -> dict[int, str]:
    """The idea behind each wrong option, by its place after shuffling."""
    if not item.mistakes or len(item.mistakes) != len(item.choices):
        return {}
    ideas = {options.index(c): " ".join((m or "").split()) for c, m in zip(item.choices, item.mistakes, strict=True)}
    return {option: idea for option, idea in ideas.items() if 0 < len(idea) <= 300}


def _title(body: s.QuizIn, resource: Resource) -> str:
    if body.scope == "topic":
        return body.topic
    if body.scope == "resource":
        return resource.title
    return f"Page {body.page_number}" if body.scope == "page" else f"Chapter with page {body.page_number}"


def _summaries(db: Db, user_id: uuid.UUID, quiz_id: uuid.UUID | None = None) -> list[s.QuizOut]:
    query = select(Quiz).where(Quiz.user_id == user_id).order_by(Quiz.created_at.desc())
    if quiz_id:
        query = query.where(Quiz.id == quiz_id)
    counts = select(QuizQuestion.quiz_id, func.count()).where(QuizQuestion.user_id == user_id)
    questions = {of_quiz: n for of_quiz, n in db.execute(counts.group_by(QuizQuestion.quiz_id))}
    correct = func.count().filter(QuizAnswer.correct)
    attempts: dict[uuid.UUID, list[tuple[uuid.UUID, int]]] = {}
    rows = db.execute(
        select(QuizAttempt.quiz_id, QuizAttempt.id, correct)
        .join(QuizAnswer, QuizAnswer.attempt_id == QuizAttempt.id)
        .where(QuizAttempt.user_id == user_id)
        .group_by(QuizAttempt.id)
        .order_by(QuizAttempt.submitted_at)
    )
    for of_quiz, attempt_id, score in rows:
        attempts.setdefault(of_quiz, []).append((attempt_id, score))
    out = []
    for quiz in db.scalars(query):
        item = s.QuizOut.model_validate(quiz)
        item.question_count = questions.get(quiz.id, 0)
        if done := attempts.get(quiz.id):
            item.attempts = len(done)
            item.last_attempt_id, item.last_correct = done[-1]
        out.append(item)
    return out


def _questions(db: Db, quiz_id: uuid.UUID) -> list[QuizQuestion]:
    return list(db.scalars(select(QuizQuestion).where(QuizQuestion.quiz_id == quiz_id).order_by(QuizQuestion.position)))


@router.get("/quizzes")
def list_quizzes(user: User, db: Db) -> list[s.QuizOut]:
    return _summaries(db, user.id)


@router.post("/quizzes")
def make_quiz(body: s.QuizIn, user: User, db: Db) -> s.QuizMadeOut:
    return _write_quiz(body, user, db)


@router.post("/learning/misconceptions/{misconception_id}/quiz")
def make_follow_up(misconception_id: uuid.UUID, user: User, db: Db) -> s.QuizMadeOut:
    """New questions from the same page, each with one option that holds the wrong idea."""
    target = find_one(db, user.id, misconception_id)
    if target.source is None or target.source.resource_id is None:
        raise HTTPException(409, "The document behind this was deleted, so no new questions can be written from it.")
    page = db.get_one(QuizQuestion, target.source.question_id).source_page
    body = s.QuizIn(resource_id=target.source.resource_id, scope="page", page_number=page, count=FOLLOW_UP_QUESTIONS)
    return _write_quiz(body, user, db, target)


def _write_quiz(body: s.QuizIn, user: Profile, db: Db, target: Found | None = None) -> s.QuizMadeOut:
    resource = owned(db, Resource, body.resource_id, user.id)
    if resource.status not in ("ready", "partial"):
        raise HTTPException(409, "This document is not ready yet.")
    if not ai.configured():
        raise HTTPException(409, "Quizzes need an AI provider, and none is configured.")
    earlier = select(QuizQuestion).join(Quiz, Quiz.id == QuizQuestion.quiz_id).where(Quiz.user_id == user.id)
    used = db.scalars(earlier.where(Quiz.source_resource_id == resource.id)).all()
    evidence = find_passages(db, user.id, resource, body, [q.source_page for q in used])
    if not evidence.passages:
        return s.QuizMadeOut(covered=False, quiz=None)

    recent = earlier.where(Quiz.subject_id == resource.subject_id).order_by(
        Quiz.created_at.desc(), QuizQuestion.position
    )
    prompts = [q.prompt for q in db.scalars(recent)]
    listed = "\n".join(" ".join(p.split())[:200].replace("</existing", "< /existing") for p in prompts[:LISTED_PROMPTS])
    names = select(Concept.name).where(Concept.subject_id == resource.subject_id).order_by(Concept.created_at.desc())
    concepts = "\n".join(n.replace("</existing", "< /existing") for n in db.scalars(names.limit(LISTED_CONCEPTS)))
    if target:
        known = {"M1": target}
    else:
        of_subject = [f for f in find(db, user.id).values() if f.concept.subject_id == resource.subject_id]
        still_held = [f for f in of_subject if f.status not in ("verified", "dismissed")][-LISTED_MISTAKES:]
        known = {f"M{i}": f for i, f in enumerate(still_held, start=1)}
    mistakes = "\n".join(f"{label} ({f.concept.name}): {f.row.belief}" for label, f in known.items())
    mistakes = mistakes.replace("</existing", "< /existing")
    parts = [
        f"Write up to {body.count} questions in {LANGUAGES[user.language]}.",
        passages_block(evidence.passages),
        f"<existing_questions>\n{listed}\n</existing_questions>",
        f"<existing_concepts>\n{concepts}\n</existing_concepts>",
        f"<existing_mistakes>\n{mistakes}\n</existing_mistakes>",
    ]
    if target:
        parts.append(FOLLOW_UP)
    if body.scope == "topic":
        parts.insert(1, f"Topic: {body.topic}. Leave out passages that are not about it.")
    messages: list[Any] = [{"role": "user", "content": "\n\n".join(parts)}]
    quiz = Quiz(
        user_id=user.id,
        subject_id=resource.subject_id,
        title=target.concept.name if target else _title(body, resource),
        source_resource_id=resource.id,
        source_title=resource.title,
    )

    usage_id = reserve_ai(db, user.id, "quiz")
    db.commit()  # releases the lock on the profile before the slow call

    usage = ai.Usage()
    questions: list[QuizQuestion] = []
    wrong: list[dict[int, str]] = []  # the ideas behind the wrong options of each question
    named: list[str] = []  # the concept of each question, empty when the reply gave none
    try:
        reply = "".join(ai.stream_answer(QUIZ, messages, usage))
        passages = {p.label: p for p in evidence.passages}
        seen = {same_question(p) for p in prompts}
        for item in parse_items(reply, WrittenQuestion):
            passage, question = passages.get(item.source), same_question(item.front)
            if passage is None or question in seen or len(questions) == body.count:
                continue
            options = [item.back, *item.choices]
            random.shuffle(options)
            ideas = _ideas(item, options)
            if target:
                ideas = {option: idea for option, idea in ideas.items() if idea == "M1"}
                if len(ideas) != 1:
                    continue  # it does not check this idea
                item.concept = target.concept.name
            seen.add(question)
            named.append(item.concept)
            wrong.append(ideas)
            words = [w for w in re.findall(r"[^\W_]+", f"{item.front} {item.back}".lower()) if len(w) > 3]
            questions.append(
                QuizQuestion(
                    user_id=user.id,
                    position=len(questions),
                    prompt=item.front,
                    options=options,
                    correct_option=options.index(item.back),
                    concept=item.concept or passage.heading,
                    explanation=item.explanation,
                    source_page=passage.page_number,
                    source_quote=pick_quote(passage.content, words),
                )
            )
    except ai.AIError as e:
        raise HTTPException(502, str(e)) from e
    finally:
        # With no quiz to show for it, this costs one of the many answers, not one of the few quizzes.
        # When no answers are left it stays a quiz, or failures could call the provider without limit.
        refund = not questions and used_today(db, user.id)[0] < get_settings().daily_ai_responses
        db.execute(
            update(UsageEvent)
            .where(UsageEvent.id == usage_id)
            .values(
                kind="answer" if refund else "quiz",
                input_tokens=usage.input_tokens,
                output_tokens=usage.output_tokens,
            )
        )
        db.commit()
    if not questions:
        return s.QuizMadeOut(covered=True, quiz=None)
    db.add(quiz)
    db.flush()
    ids = _concept_ids(db, user.id, resource.subject_id, named)
    for q, name in zip(questions, named, strict=True):
        q.quiz_id, q.concept_id = quiz.id, ids.get(concept_key(name))
    db.add_all(questions)
    db.flush()
    _save_traps(db, questions, wrong, known)
    db.commit()
    return s.QuizMadeOut(covered=True, quiz=_summaries(db, user.id, quiz.id)[0])


@router.get("/quizzes/{quiz_id}")
def get_quiz(quiz_id: uuid.UUID, user: User, db: Db) -> s.QuizQuestionsOut:
    owned(db, Quiz, quiz_id, user.id)
    questions = [s.QuestionOut.model_validate(q) for q in _questions(db, quiz_id)]
    return s.QuizQuestionsOut(**_summaries(db, user.id, quiz_id)[0].model_dump(), questions=questions)


@router.delete("/quizzes/{quiz_id}", status_code=204)
def delete_quiz(quiz_id: uuid.UUID, user: User, db: Db) -> None:
    db.delete(owned(db, Quiz, quiz_id, user.id))
    db.flush()
    forget_unused(db, user.id)
    db.commit()


def _result(db: Db, attempt: QuizAttempt) -> s.AttemptOut:
    quiz = db.get_one(Quiz, attempt.quiz_id)
    answers = {a.question_id: a for a in db.scalars(select(QuizAnswer).where(QuizAnswer.attempt_id == attempt.id))}
    before = select(QuizAttempt.id).where(
        QuizAttempt.quiz_id == quiz.id, QuizAttempt.submitted_at < attempt.submitted_at
    )
    questions = _questions(db, quiz.id)
    results = [result_of(q, answers[q.id].choice, answers[q.id].correct) for q in questions]
    traps = select(QuizTrap.question_id, QuizTrap.option, QuizTrap.misconception_id)
    chosen = {(q, o): m for q, o, m in db.execute(traps.where(QuizTrap.question_id.in_([q.id for q in questions])))}
    if chosen:
        found = find(db, attempt.user_id)
        for r in results:
            if r.choice is not None and (held := found.get(chosen.get((r.id, r.choice), uuid.UUID(int=0)))):
                if held.status != "dismissed":
                    r.belief, r.misconception_id = held.row.belief, held.row.id
    return s.AttemptOut(
        id=attempt.id,
        quiz_id=quiz.id,
        subject_id=quiz.subject_id,
        title=quiz.title,
        source_resource_id=quiz.source_resource_id,
        source_title=quiz.source_title,
        submitted_at=attempt.submitted_at,
        retake=db.scalar(before.limit(1)) is not None,
        results=results,
    )


@router.post("/quizzes/{quiz_id}/attempts")
def submit_quiz(quiz_id: uuid.UUID, body: s.AttemptIn, user: User, db: Db) -> s.AttemptOut:
    # Locking the quiz first makes a repeated request wait, then find the first one's attempt.
    owned(db, Quiz, quiz_id, user.id, lock=True)
    earlier = db.scalar(
        select(QuizAttempt).where(QuizAttempt.user_id == user.id, QuizAttempt.operation_id == body.operation_id)
    )
    if earlier:
        if earlier.quiz_id != quiz_id:
            raise HTTPException(409, "That operation id was already used for another quiz.")
        return _result(db, earlier)
    questions = {q.id: q for q in _questions(db, quiz_id)}
    choices = {a.question_id: a.choice for a in body.answers}
    if len(choices) < len(body.answers) or any(
        q not in questions or choice >= len(questions[q].options) for q, choice in choices.items()
    ):
        raise HTTPException(422, "Those answers do not match this quiz.")
    attempt = QuizAttempt(
        user_id=user.id, quiz_id=quiz_id, operation_id=body.operation_id, submitted_at=datetime.now(UTC)
    )
    db.add(attempt)
    db.flush()
    db.add_all(
        QuizAnswer(
            attempt_id=attempt.id,
            question_id=q.id,
            user_id=user.id,
            choice=choices.get(q.id),
            correct=choices.get(q.id) == q.correct_option,
        )
        for q in questions.values()
    )
    db.commit()
    return _result(db, attempt)


@router.get("/attempts/{attempt_id}")
def get_attempt(attempt_id: uuid.UUID, user: User, db: Db) -> s.AttemptOut:
    return _result(db, owned(db, QuizAttempt, attempt_id, user.id))
