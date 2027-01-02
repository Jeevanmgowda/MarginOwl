import uuid

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models import (
    Card,
    CardImage,
    Concept,
    Conversation,
    Deck,
    Highlight,
    Misconception,
    Note,
    Quiz,
    QuizAttempt,
    Resource,
    SavedPassage,
    Subject,
    Suggestion,
)


def owned[
    T: (
        Subject,
        Resource,
        Conversation,
        Card,
        CardImage,
        Highlight,
        Deck,
        Suggestion,
        Quiz,
        QuizAttempt,
        Concept,
        Misconception,
        Note,
        SavedPassage,
    )
](db: Session, model: type[T], item_id: uuid.UUID, user_id: uuid.UUID, *, lock: bool = False) -> T:
    """Load a row the user owns. Someone else's row gives the same 404 as one that does not exist."""
    row = db.get(model, item_id, with_for_update=lock or None, populate_existing=lock)
    if row is None or row.user_id != user_id:
        raise HTTPException(404, f"{model.__name__} not found")
    return row
