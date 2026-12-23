"""Quizzes written by AI from a student's own document. The server grades them by comparing options, without AI."""

import random
import re
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import StringConstraints
from sqlalchemy import func, select, update

from app import ai
from app import schemas as s
from app.auth import Db, User
from app.config import get_settings
from app.models import Quiz, QuizAnswer, QuizAttempt, QuizQuestion, Resource, UsageEvent
from app.owned import owned
from app.prompts import LANGUAGES, QUIZ
from app.retrieval import pick_quote
from app.suggestions import WrittenCard, find_passages, parse_items, same_question
from app.tutor import passages_block, reserve_ai, used_today

router = APIRouter(tags=["quizzes"])
LISTED_PROMPTS = 60


class WrittenQuestion(WrittenCard):
    kind: Literal["multiple_choice"] = "multiple_choice"
    concept: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""
    explanation: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""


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
    parts = [
        f"Write up to {body.count} questions in {LANGUAGES[user.language]}.",
        passages_block(evidence.passages),
        f"<existing_questions>\n{listed}\n</existing_questions>",
    ]
    if body.scope == "topic":
        parts.insert(1, f"Topic: {body.topic}. Leave out passages that are not about it.")
    messages: list[Any] = [{"role": "user", "content": "\n\n".join(parts)}]
    quiz = Quiz(
        user_id=user.id,
        subject_id=resource.subject_id,
        title=_title(body, resource),
        source_resource_id=resource.id,
        source_title=resource.title,
    )

    usage_id = reserve_ai(db, user.id, "quiz")
    db.commit()  # releases the lock on the profile before the slow call

    usage = ai.Usage()
    questions: list[QuizQuestion] = []
    try:
        reply = "".join(ai.stream_answer(QUIZ, messages, usage))
        passages = {p.label: p for p in evidence.passages}
        seen = {same_question(p) for p in prompts}
        for item in parse_items(reply, WrittenQuestion):
            passage, question = passages.get(item.source), same_question(item.front)
            if passage is None or question in seen or len(questions) == body.count:
                continue
            seen.add(question)
            options = [item.back, *item.choices]
            random.shuffle(options)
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
    for q in questions:
        q.quiz_id = quiz.id
    db.add_all(questions)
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
    db.commit()


def _result(db: Db, attempt: QuizAttempt) -> s.AttemptOut:
    quiz = db.get_one(Quiz, attempt.quiz_id)
    answers = {a.question_id: a for a in db.scalars(select(QuizAnswer).where(QuizAnswer.attempt_id == attempt.id))}
    before = select(QuizAttempt.id).where(
        QuizAttempt.quiz_id == quiz.id, QuizAttempt.submitted_at < attempt.submitted_at
    )
    return s.AttemptOut(
        id=attempt.id,
        quiz_id=quiz.id,
        subject_id=quiz.subject_id,
        title=quiz.title,
        source_resource_id=quiz.source_resource_id,
        source_title=quiz.source_title,
        submitted_at=attempt.submitted_at,
        retake=db.scalar(before.limit(1)) is not None,
        results=[
            s.ResultOut(
                id=q.id,
                prompt=q.prompt,
                options=q.options,
                choice=answers[q.id].choice,
                correct=answers[q.id].correct,
                correct_option=q.correct_option,
                concept=q.concept,
                explanation=q.explanation,
                source_page=q.source_page,
                source_quote=q.source_quote,
            )
            for q in _questions(db, quiz.id)
        ],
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
