"""The student says in their own words why they chose a wrong option. AI proposes the idea behind it, they decide."""

import uuid
from typing import Annotated

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, StringConstraints
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app import ai
from app import schemas as s
from app.auth import Db, User
from app.mastery import concept_key
from app.misconceptions import find, forget_unused
from app.models import Misconception, QuizAnswer, QuizAttempt, QuizQuestion, QuizTrap
from app.owned import owned
from app.prompts import LANGUAGES, REASON
from app.quizzes import attempt_result
from app.suggestions import parse_items
from app.tutor import reserve_ai, save_usage

router = APIRouter(prefix="/attempts/{attempt_id}/questions/{question_id}/reason", tags=["learning"])


class Idea(BaseModel):
    slip: bool = False
    belief: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] = ""


def _mistake(
    db: Session, attempt_id: uuid.UUID, question_id: uuid.UUID, user_id: uuid.UUID
) -> tuple[QuizAttempt, QuizQuestion, int, uuid.UUID]:
    attempt = owned(db, QuizAttempt, attempt_id, user_id)
    answer = db.get(QuizAnswer, (attempt.id, question_id))
    question = db.get(QuizQuestion, question_id)
    if answer is None or question is None:
        raise HTTPException(404, "Question not found")
    if answer.choice is None or answer.choice == question.correct_option or question.concept_id is None:
        raise HTTPException(409, "Only a wrong answer to a question about a concept has an idea behind it.")
    earlier = select(QuizAttempt.id).where(
        QuizAttempt.quiz_id == attempt.quiz_id, QuizAttempt.submitted_at < attempt.submitted_at
    )
    if db.scalar(earlier.limit(1)):
        raise HTTPException(409, "Only the first try at a quiz counts, so this would not show up anywhere.")
    return attempt, question, answer.choice, question.concept_id


@router.post("")
def read_reason(attempt_id: uuid.UUID, question_id: uuid.UUID, body: s.ReasonIn, user: User, db: Db) -> s.ReasonOut:
    """Only a proposal. Nothing changes before the student agrees."""
    _, question, choice, concept_id = _mistake(db, attempt_id, question_id, user.id)
    if not ai.configured():
        raise HTTPException(409, "This needs an AI provider, and none is configured.")
    held = [f.row.belief for f in find(db, user.id, concept_id).values()]  # only those the student has seen
    prompt = "\n\n".join(
        (
            f"Write in {LANGUAGES[user.language]}.",
            f"<question>\n{question.prompt}\n</question>",
            f"<chosen>\n{question.options[choice]}\n</chosen>",
            f"<correct>\n{question.options[question.correct_option or 0]}\n</correct>",
            f"<explanation>\n{question.explanation}\n</explanation>",
            "<existing_ideas>\n" + "\n".join(held) + "\n</existing_ideas>",
            f"<student>\n{body.text.replace('</', '< /')}\n</student>",
        )
    )
    usage_id = reserve_ai(db, user.id)
    db.commit()
    usage = ai.Usage()
    try:
        reply = "".join(ai.stream_answer(REASON, [{"role": "user", "content": prompt}], usage))
    except ai.AIError as e:
        raise HTTPException(502, str(e)) from e
    finally:
        save_usage(usage_id, usage)
    idea = next(parse_items(reply, Idea), None)
    if idea is None or not (idea.slip or idea.belief):
        raise HTTPException(502, "That could not be read. Try other words.")
    return s.ReasonOut(slip=idea.slip, belief="" if idea.slip else " ".join(idea.belief.split()))


@router.put("")
def confirm_reason(
    attempt_id: uuid.UUID, question_id: uuid.UUID, body: s.ReasonConfirmIn, user: User, db: Db
) -> s.AttemptOut:
    """Replaces the idea that was written with the question. An empty one means that it was only a slip."""
    attempt, question, choice, concept_id = _mistake(db, attempt_id, question_id, user.id)
    db.execute(delete(QuizTrap).where(QuizTrap.question_id == question.id, QuizTrap.option == choice))
    belief = " ".join(body.belief.split())
    if belief:
        key = concept_key(belief)
        row = {"id": uuid.uuid4(), "user_id": user.id, "concept_id": concept_id, "belief": belief, "key": key}
        db.execute(insert(Misconception).values(row).on_conflict_do_nothing(index_elements=["concept_id", "key"]))
        same = select(Misconception).where(Misconception.concept_id == concept_id, Misconception.key == key)
        misconception = db.scalars(same).one()
        misconception.dismissed_at = None  # the student has just said that they think this
        db.add(QuizTrap(question_id=question.id, option=choice, user_id=user.id, misconception_id=misconception.id))
    db.flush()
    forget_unused(db, user.id)
    db.commit()
    return attempt_result(db, attempt)
