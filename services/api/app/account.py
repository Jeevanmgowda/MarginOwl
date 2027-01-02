"""Everything MarginOwl holds about one student, for the data export."""

from typing import Any

from sqlalchemy import Select, select
from sqlalchemy.orm import Session

from app.models import (
    Bookmark,
    Card,
    Concept,
    ConceptNeed,
    Conversation,
    Deck,
    Highlight,
    Message,
    MessageCitation,
    Misconception,
    Note,
    Paper,
    PlanDay,
    PlanTopic,
    PlanWeekday,
    Profile,
    Quiz,
    QuizAnswer,
    QuizAttempt,
    QuizDraft,
    QuizQuestion,
    QuizTrap,
    ReadingEvent,
    Resource,
    ReviewEvent,
    SavedPassage,
    Subject,
    Suggestion,
    UsageEvent,
)

# Files and what is derived from them, secrets, or nothing about a student. A test fails when a new table is neither
# exported nor listed here.
NOT_EXPORTED = {"ai_controls", "card_images", "resource_pages", "resource_chunks", "extension_sessions", "index_jobs"}
INTERNAL_COLUMNS = {"user_id", "storage_key", "chunk_id"}


def export(db: Session, user: Profile) -> dict[str, Any]:
    owned_tables = (
        *(Subject, Note, Resource, Highlight, Bookmark, Conversation),
        *(Deck, Card, Suggestion, SavedPassage, ReviewEvent, UsageEvent),
        *(Concept, ConceptNeed, Quiz, QuizQuestion, QuizAttempt, QuizAnswer, QuizDraft),
        *(Misconception, QuizTrap, PlanTopic, PlanDay, PlanWeekday, Paper, ReadingEvent),
    )
    queries: dict[str, Select[Any]] = {"profiles": select(Profile).where(Profile.id == user.id)}
    for model in owned_tables:
        queries[model.__tablename__] = select(model).where(model.user_id == user.id)
    messages = select(Message).join(Conversation, Conversation.id == Message.conversation_id)
    queries["messages"] = messages.where(Conversation.user_id == user.id).order_by(Message.created_at)
    queries["message_citations"] = (
        select(MessageCitation)
        .join(Message, Message.id == MessageCitation.message_id)
        .join(Conversation, Conversation.id == Message.conversation_id)
        .where(Conversation.user_id == user.id)
    )
    return {
        name: [
            {c.name: getattr(row, c.name) for c in row.__table__.columns if c.name not in INTERNAL_COLUMNS}
            for row in db.scalars(query)
        ]
        for name, query in queries.items()
    }
