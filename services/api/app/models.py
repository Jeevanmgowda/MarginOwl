import hashlib
import uuid
from datetime import date, datetime
from typing import Any

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Computed,
    DateTime,
    ForeignKey,
    Index,
    LargeBinary,
    MetaData,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, TSVECTOR
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app.config import get_settings

EMBEDDING_DIMENSIONS = 1536


class Base(DeclarativeBase):
    metadata = MetaData(
        naming_convention={
            "ix": "ix_%(column_0_N_label)s",
            "uq": "uq_%(table_name)s_%(column_0_N_name)s",
            "ck": "ck_%(table_name)s_%(constraint_name)s",
            "fk": "fk_%(table_name)s_%(column_0_N_name)s_%(referred_table_name)s",
            "pk": "pk_%(table_name)s",
        }
    )
    type_annotation_map = {
        str: Text,
        datetime: DateTime(timezone=True),
        dict[str, Any]: JSONB,
        list[str]: JSONB,
    }


def pk() -> Mapped[uuid.UUID]:
    return mapped_column(primary_key=True, default=uuid.uuid4)


def owner() -> Mapped[uuid.UUID]:
    return mapped_column(ForeignKey("profiles.id", ondelete="CASCADE"), index=True)


def created() -> Mapped[datetime]:
    return mapped_column(server_default=func.now())


class Profile(Base):
    __tablename__ = "profiles"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True)  # same id as the auth provider's user
    email: Mapped[str]
    display_name: Mapped[str] = mapped_column(server_default="")
    language: Mapped[str] = mapped_column(server_default="en")
    explanation_style: Mapped[str] = mapped_column(server_default="standard")
    university: Mapped[str] = mapped_column(server_default="")
    degree: Mapped[str] = mapped_column(server_default="")
    study_year: Mapped[str] = mapped_column(server_default="")
    study_time: Mapped[str] = mapped_column(server_default="")
    daily_minutes: Mapped[int | None]
    recall_target: Mapped[float] = mapped_column(server_default="0.9")  # how likely a due card should still be known
    onboarded_at: Mapped[datetime | None]
    ai_blocked: Mapped[bool] = mapped_column(server_default="false")  # by an admin
    created_at: Mapped[datetime] = created()

    @property
    def is_admin(self) -> bool:
        return str(self.id) in get_settings().admins


class AiControl(Base):
    """What an admin decided about AI for everybody. There is at most one row."""

    __tablename__ = "ai_controls"
    __table_args__ = (CheckConstraint("id = 1", name="one_row"),)
    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    paused: Mapped[bool]
    monthly_token_ceiling: Mapped[int | None] = mapped_column(BigInteger)  # empty means the one in the settings


class Subject(Base):
    __tablename__ = "subjects"
    __table_args__ = (UniqueConstraint("user_id", "name"),)
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    name: Mapped[str]
    exam_date: Mapped[date | None]
    created_at: Mapped[datetime] = created()


class Resource(Base):
    __tablename__ = "resources"
    __table_args__ = (
        UniqueConstraint("user_id", "sha256"),
        CheckConstraint("status in ('queued','processing','ready','partial','failed')", name="status"),
    )
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    subject_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"), index=True)
    title: Mapped[str]
    storage_key: Mapped[str]
    size_bytes: Mapped[int] = mapped_column(BigInteger)
    sha256: Mapped[str]
    status: Mapped[str] = mapped_column(server_default="queued")
    status_detail: Mapped[str] = mapped_column(server_default="")
    status_changed_at: Mapped[datetime] = created()
    page_count: Mapped[int | None]
    last_page: Mapped[int] = mapped_column(server_default="1")
    last_opened_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = created()

    @property
    def file_version(self) -> str:
        return hashlib.sha256(self.storage_key.encode()).hexdigest()[:16]


class ResourcePage(Base):
    __tablename__ = "resource_pages"
    resource_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("resources.id", ondelete="CASCADE"), primary_key=True)
    page_number: Mapped[int] = mapped_column(primary_key=True)
    text: Mapped[str]
    warning: Mapped[str] = mapped_column(server_default="")


class ReadingEvent(Base):
    """Append-only: how long a page was open while the student was active."""

    __tablename__ = "reading_events"
    __table_args__ = (Index("ix_reading_events_user_time", "user_id", "read_at"),)
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("profiles.id", ondelete="CASCADE"))
    resource_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("resources.id", ondelete="CASCADE"), index=True)
    page_number: Mapped[int]
    seconds: Mapped[int]
    read_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Highlight(Base):
    __tablename__ = "highlights"
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    resource_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("resources.id", ondelete="CASCADE"), index=True)
    page_number: Mapped[int]
    # Counts only the letters and digits before the highlight, as the reader does, so a repeated phrase stays put.
    start: Mapped[int]
    quote: Mapped[str]
    created_at: Mapped[datetime] = created()


class Bookmark(Base):
    __tablename__ = "bookmarks"
    resource_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("resources.id", ondelete="CASCADE"), primary_key=True)
    page_number: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[uuid.UUID] = owner()
    created_at: Mapped[datetime] = created()


class ResourceChunk(Base):
    __tablename__ = "resource_chunks"
    __table_args__ = (
        UniqueConstraint("resource_id", "position"),
        Index("ix_resource_chunks_tsv", "tsv", postgresql_using="gin"),
        Index(
            "ix_resource_chunks_embedding",
            "embedding",
            postgresql_using="hnsw",
            postgresql_ops={"embedding": "vector_cosine_ops"},
        ),
    )
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    resource_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("resources.id", ondelete="CASCADE"))
    position: Mapped[int]
    page_number: Mapped[int]
    chapter: Mapped[str] = mapped_column(server_default="")
    heading: Mapped[str] = mapped_column(server_default="")
    content: Mapped[str]
    tsv: Mapped[Any] = mapped_column(
        TSVECTOR,
        Computed(
            "setweight(to_tsvector('english', heading), 'A') || setweight(to_tsvector('english', content), 'B')",
            persisted=True,
        ),
    )
    embedding: Mapped[Any | None] = mapped_column(Vector(EMBEDDING_DIMENSIONS))
    embedding_model: Mapped[str | None]


class IndexJob(Base):
    """A document whose passages changed or went away, for the optional second search index. Triggers write it."""

    __tablename__ = "index_jobs"
    resource_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)  # it has to outlive the document
    generation: Mapped[int] = mapped_column(BigInteger)  # a new one with every change
    done_generation: Mapped[int | None] = mapped_column(BigInteger)
    collection: Mapped[str | None]
    sent: Mapped[bool] = mapped_column(server_default="false")  # something may be there that has to be removed
    attempts: Mapped[int] = mapped_column(server_default="0")
    next_try_at: Mapped[datetime] = mapped_column(server_default=func.now(), index=True)
    lease: Mapped[uuid.UUID | None]
    lease_until: Mapped[datetime | None]
    purged_at: Mapped[datetime | None]
    changed_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Conversation(Base):
    __tablename__ = "conversations"
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    subject_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"), index=True)
    resource_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("resources.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = created()


class Message(Base):
    __tablename__ = "messages"
    __table_args__ = (Index("ix_messages_conversation", "conversation_id", "created_at"),)
    id: Mapped[uuid.UUID] = pk()
    conversation_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"))
    role: Mapped[str]
    content: Mapped[str]
    evidence: Mapped[str] = mapped_column(server_default="")
    missing_terms: Mapped[list[str]] = mapped_column(server_default="[]")
    # clock_timestamp: a question and its answer can share a transaction, and now() would tie them
    created_at: Mapped[datetime] = mapped_column(server_default=func.clock_timestamp())


class MessageCitation(Base):
    """A snapshot of the evidence, so an answer still shows its sources after a resource is deleted."""

    __tablename__ = "message_citations"
    message_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("messages.id", ondelete="CASCADE"), primary_key=True)
    label: Mapped[str] = mapped_column(primary_key=True)
    chunk_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("resource_chunks.id", ondelete="SET NULL"))
    resource_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("resources.id", ondelete="SET NULL"))
    resource_title: Mapped[str]
    page_number: Mapped[int]
    heading: Mapped[str]
    quote: Mapped[str]


class Deck(Base):
    __tablename__ = "decks"
    __table_args__ = (UniqueConstraint("subject_id", "name"),)
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    subject_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"))
    name: Mapped[str]
    created_at: Mapped[datetime] = created()


CARD_KINDS = (
    "basic",
    "reverse",
    "cloze",
    "multiple_choice",
    "formula",
    "code",
    "comparison",
    "application",
    "explanation",
)


def kind_check(*more: str) -> CheckConstraint:
    return CheckConstraint(f"kind in ({', '.join(repr(k) for k in (*CARD_KINDS, *more))})", name="kind")


class CardContent:
    """What a card and a suggested card have in common."""

    subject_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"), index=True)
    deck_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("decks.id", ondelete="SET NULL"), index=True)
    kind: Mapped[str] = mapped_column(server_default="basic")
    front: Mapped[str]
    back: Mapped[str]
    hint: Mapped[str] = mapped_column(server_default="")
    choices: Mapped[list[str]] = mapped_column(server_default="[]")  # only the wrong ones, the right one is `back`
    source_resource_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("resources.id", ondelete="SET NULL"), index=True
    )
    source_title: Mapped[str] = mapped_column(server_default="")
    source_page: Mapped[int | None]
    source_quote: Mapped[str] = mapped_column(server_default="")


class Suggestion(CardContent, Base):
    """A card written by AI that the student has not approved. Approving it creates a card and deletes this row."""

    __tablename__ = "card_suggestions"
    __table_args__ = (kind_check(),)
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    # clock_timestamp: cards from one request share a transaction, and now() would tie them
    created_at: Mapped[datetime] = mapped_column(server_default=func.clock_timestamp())


class CardImage(Base):
    """A picture that one or more cards ask about. In the database, so that it goes with its subject or account."""

    __tablename__ = "card_images"
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    subject_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"), index=True)
    data: Mapped[bytes] = mapped_column(LargeBinary)
    size_bytes: Mapped[int]
    created_at: Mapped[datetime] = created()


class Card(CardContent, Base):
    __tablename__ = "cards"
    __table_args__ = (Index("ix_cards_due", "user_id", "due_at"), kind_check("image"))
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("profiles.id", ondelete="CASCADE"))
    source_url: Mapped[str] = mapped_column(server_default="")  # a web page, saved by the extension
    image_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("card_images.id", ondelete="CASCADE"), index=True)
    picture: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))  # as in schemas.Picture
    fsrs_state: Mapped[dict[str, Any]]
    due_at: Mapped[datetime]
    created_at: Mapped[datetime] = created()


class SavedPassage(Base):
    """Text from a web page that the student kept without making a card."""

    __tablename__ = "saved_passages"
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    subject_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"), index=True)
    text: Mapped[str]
    source_url: Mapped[str]  # empty when the page has no web address
    source_title: Mapped[str]
    created_at: Mapped[datetime] = created()


class ReviewEvent(Base):
    """Append-only: ratings and times never change, and rows only disappear with the card or account.

    The states around a review are worked out again when an earlier one arrives late from an offline device.
    """

    __tablename__ = "review_events"
    __table_args__ = (
        UniqueConstraint("user_id", "operation_id"),
        Index("ix_review_events_user_time", "user_id", "reviewed_at"),
        CheckConstraint("rating between 1 and 4", name="rating"),
    )
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("profiles.id", ondelete="CASCADE"))
    card_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("cards.id", ondelete="CASCADE"), index=True)
    operation_id: Mapped[uuid.UUID]
    rating: Mapped[int]
    duration_ms: Mapped[int | None]
    hint_used: Mapped[bool] = mapped_column(server_default="false")
    state_before: Mapped[dict[str, Any]]
    state_after: Mapped[dict[str, Any]]
    scheduler_version: Mapped[str]
    reviewed_at: Mapped[datetime]


class Concept(Base):
    """An idea that questions test. Its id stays the same while quizzes come and go."""

    __tablename__ = "concepts"
    __table_args__ = (UniqueConstraint("subject_id", "key"),)
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    subject_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"))
    name: Mapped[str]
    key: Mapped[str]  # the name without differences in case and spacing
    definition: Mapped[str] = mapped_column(server_default="")
    # Set on an old name, or on a concept that was joined with another. Questions only point to the other one.
    merged_into_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("concepts.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = created()


class ConceptNeed(Base):
    """The student said that `needs_id` has to be understood before `concept_id`. There are never loops."""

    __tablename__ = "concept_needs"
    concept_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("concepts.id", ondelete="CASCADE"), primary_key=True)
    needs_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("concepts.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    user_id: Mapped[uuid.UUID] = owner()


class Note(Base):
    __tablename__ = "notes"
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    subject_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"), index=True)
    versions: Mapped[list[Any]] = mapped_column(JSONB)


class Paper(Base):
    """A document that the student said is a past exam paper, with the questions found in it."""

    __tablename__ = "papers"
    resource_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("resources.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = owner()
    questions: Mapped[list[Any]] = mapped_column(JSONB)  # as in papers.PaperQuestion
    left_out: Mapped[int]  # questions whose text was not on the page
    pages_read: Mapped[int]
    created_at: Mapped[datetime] = created()


class Quiz(Base):
    exam: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    __tablename__ = "quizzes"
    __table_args__ = (CheckConstraint("kind in ('multiple_choice','written','mixed')", name="kind"),)
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    subject_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"), index=True)
    title: Mapped[str]
    source_resource_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("resources.id", ondelete="SET NULL"), index=True
    )
    source_title: Mapped[str]
    kind: Mapped[str] = mapped_column(server_default="multiple_choice")
    time_limit: Mapped[int | None]  # in minutes
    created_at: Mapped[datetime] = created()


class QuizQuestion(Base):
    """Multiple choice has options in the order they were shuffled into. A written one has an answer and a rubric."""

    __tablename__ = "quiz_questions"
    __table_args__ = (UniqueConstraint("quiz_id", "position"),)
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    quiz_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("quizzes.id", ondelete="CASCADE"))
    position: Mapped[int]
    prompt: Mapped[str]
    options: Mapped[list[str]]
    correct_option: Mapped[int | None]
    answer: Mapped[str] = mapped_column(server_default="")
    rubric: Mapped[list[str]] = mapped_column(server_default="[]")  # what a good answer has to say
    concept: Mapped[str]  # as written with the question, or the section heading when no concept was named
    concept_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("concepts.id", ondelete="SET NULL"), index=True)
    explanation: Mapped[str]
    source_page: Mapped[int]
    source_quote: Mapped[str]


class Misconception(Base):
    """A wrong idea about a concept. It stays hidden until the student chooses an option that holds it."""

    __tablename__ = "misconceptions"
    __table_args__ = (UniqueConstraint("concept_id", "key"),)
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    concept_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("concepts.id", ondelete="CASCADE"))
    belief: Mapped[str]
    key: Mapped[str]  # the belief without differences in case and spacing
    dismissed_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = created()


class QuizTrap(Base):
    """A wrong option, and the wrong idea it holds."""

    __tablename__ = "quiz_traps"
    question_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("quiz_questions.id", ondelete="CASCADE"), primary_key=True
    )
    option: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[uuid.UUID] = owner()
    misconception_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("misconceptions.id", ondelete="CASCADE"), index=True)


class QuizAttempt(Base):
    """Append-only, like review events. Choices are graded at once, and AI adds its marks to written answers later."""

    __tablename__ = "quiz_attempts"
    __table_args__ = (UniqueConstraint("user_id", "operation_id"),)
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("profiles.id", ondelete="CASCADE"))
    quiz_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("quizzes.id", ondelete="CASCADE"), index=True)
    operation_id: Mapped[uuid.UUID]
    started_at: Mapped[datetime | None]
    submitted_at: Mapped[datetime]


class QuizDraft(Base):
    flags: Mapped[list[str]] = mapped_column(JSONB, server_default="[]")
    """An attempt that is not finished. It is deleted when the attempt is submitted."""

    __tablename__ = "quiz_drafts"
    quiz_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("quizzes.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = owner()
    operation_id: Mapped[uuid.UUID]
    started_at: Mapped[datetime]
    answers: Mapped[list[Any]] = mapped_column(JSONB, server_default="[]")


class QuizAnswer(Base):
    __tablename__ = "quiz_answers"
    attempt_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("quiz_attempts.id", ondelete="CASCADE"), primary_key=True)
    question_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("quiz_questions.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    user_id: Mapped[uuid.UUID] = owner()
    choice: Mapped[int | None]  # empty when the student left it out
    correct: Mapped[bool | None]  # empty for a written answer until it is marked
    text: Mapped[str] = mapped_column(server_default="")
    points: Mapped[list[Any] | None] = mapped_column(JSONB(none_as_null=True))  # AI's mark for each rubric entry
    feedback: Mapped[str] = mapped_column(server_default="")


class PlanTopic(Base):
    """What the student decided about a chapter. The plan itself is worked out and never stored."""

    __tablename__ = "plan_topics"
    __table_args__ = (CheckConstraint("importance in ('skip','low','normal','high')", name="importance"),)
    resource_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("resources.id", ondelete="CASCADE"), primary_key=True)
    chapter: Mapped[str] = mapped_column(primary_key=True)
    user_id: Mapped[uuid.UUID] = owner()
    importance: Mapped[str]
    moved_to: Mapped[date | None]
    done_on: Mapped[date | None]


class PlanDay(Base):
    """A day with other minutes than usual, such as 0 for a day off."""

    __tablename__ = "plan_days"
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("profiles.id", ondelete="CASCADE"), primary_key=True)
    day: Mapped[date] = mapped_column(primary_key=True)
    minutes: Mapped[int]


class PlanWeekday(Base):
    """Minutes that repeat every week, for lectures or a job. A changed day in `PlanDay` wins."""

    __tablename__ = "plan_weekdays"
    __table_args__ = (CheckConstraint("weekday between 0 and 6", name="weekday"),)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("profiles.id", ondelete="CASCADE"), primary_key=True)
    weekday: Mapped[int] = mapped_column(primary_key=True)  # Monday is 0
    minutes: Mapped[int]


class ExtensionSession(Base):
    """One connected browser. It starts as a code that works once, and becomes a token. Only their hashes are stored."""

    __tablename__ = "extension_sessions"
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = owner()
    code_hash: Mapped[str | None] = mapped_column(unique=True)
    challenge: Mapped[str]
    token_hash: Mapped[str | None] = mapped_column(unique=True)
    expires_at: Mapped[datetime]
    last_used_at: Mapped[datetime | None]
    can_search: Mapped[bool] = mapped_column(server_default="false")
    created_at: Mapped[datetime] = created()


class UsageEvent(Base):
    __tablename__ = "usage_events"
    __table_args__ = (Index("ix_usage_events_user_time", "user_id", "created_at"),)
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("profiles.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(server_default="answer")  # "answer", "cards" or "quiz"
    card_count: Mapped[int] = mapped_column(server_default="0")
    provider: Mapped[str]
    model: Mapped[str]
    input_tokens: Mapped[int] = mapped_column(server_default="0")
    output_tokens: Mapped[int] = mapped_column(server_default="0")
    created_at: Mapped[datetime] = created()
