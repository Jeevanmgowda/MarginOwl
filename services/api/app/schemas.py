import uuid
from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, StringConstraints


def _limit(max_length: int) -> StringConstraints:
    return StringConstraints(strip_whitespace=True, min_length=1, max_length=max_length)


Name = Annotated[str, _limit(120)]
ShortText = Annotated[str, _limit(2000)]
LongText = Annotated[str, _limit(8000)]
OptionalText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)]
Language = Literal["en", "kn", "hi"]
Mode = Literal[
    "standard",
    "simplify",
    "deep_dive",
    "step_by_step",
    "example",
    "exam_answer",
    "prerequisites",
    "compare",
    "socratic",
]


class Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class AppConfigOut(BaseModel):
    auth_mode: Literal["dev", "supabase"]
    ai: Literal["none", "live", "demo"]
    ai_model: str
    semantic_search: bool
    max_upload_bytes: int


Password = Annotated[str, Field(min_length=8, max_length=200)]


class DevSignIn(BaseModel):
    email: EmailStr


class Credentials(BaseModel):
    email: EmailStr
    password: Password


class SignUpOut(BaseModel):
    signed_in: bool


class ProfileIn(Out):
    display_name: OptionalText = ""
    language: Language = "en"
    explanation_style: Mode = "standard"
    university: OptionalText = ""
    degree: OptionalText = ""
    study_year: OptionalText = ""
    study_time: Literal["", "morning", "afternoon", "evening", "night"] = ""
    daily_minutes: Annotated[int, Field(ge=5, le=1440)] | None = None


class MeOut(ProfileIn):
    id: uuid.UUID
    email: str
    onboarded_at: datetime | None


class RecoverIn(BaseModel):
    email: EmailStr


class RecoveryToken(BaseModel):
    token_hash: Annotated[str, Field(min_length=1, max_length=500)]


class NewPassword(BaseModel):
    password: Password


class DeleteAccount(BaseModel):
    email: str


class SubjectIn(BaseModel):
    name: Name
    exam_date: date | None = None


class SubjectOut(Out):
    id: uuid.UUID
    name: str
    exam_date: date | None
    resource_count: int = 0
    card_count: int = 0
    due_count: int = 0


class ResourceOut(Out):
    id: uuid.UUID
    subject_id: uuid.UUID
    title: str
    status: Literal["queued", "processing", "ready", "partial", "failed"]
    status_detail: str
    size_bytes: int
    page_count: int | None
    last_page: int
    last_opened_at: datetime | None
    created_at: datetime


class PositionIn(BaseModel):
    page: Annotated[int, Field(ge=1)]


class HighlightIn(BaseModel):
    page_number: Annotated[int, Field(ge=1)]
    start: Annotated[int, Field(ge=0, le=10_000_000)]
    quote: Annotated[str, _limit(4000)]


class HighlightOut(Out):
    id: uuid.UUID
    page_number: int
    start: int
    quote: str


class MarksOut(BaseModel):
    bookmarks: list[int]
    highlights: list[HighlightOut]


class SearchHit(BaseModel):
    """One page. The text is the first match with what surrounds it."""

    page_number: int
    matches: int
    before: str
    match: str
    after: str


class SearchOut(BaseModel):
    total_pages: int
    hits: list[SearchHit]


class ExplainIn(BaseModel):
    question: ShortText
    resource_id: uuid.UUID
    scope: Literal["selection", "page", "chapter", "resource", "subject"] = "resource"
    mode: Mode = "standard"
    language: Language = "en"
    selected_text: Annotated[str, Field(max_length=4000)] = ""
    page_number: Annotated[int, Field(ge=1)] | None = None
    allow_general_knowledge: bool = False
    conversation_id: uuid.UUID | None = None


class CitationOut(Out):
    label: str
    resource_id: uuid.UUID | None
    resource_title: str
    page_number: int
    heading: str
    quote: str


Evidence = Literal["", "supported", "weak", "insufficient", "general", "passages"]


class MessageOut(Out):
    id: uuid.UUID
    role: Literal["user", "assistant"]
    content: str
    evidence: Evidence
    missing_terms: list[str]
    citations: list[CitationOut] = []


class ConversationOut(BaseModel):
    id: uuid.UUID | None
    messages: list[MessageOut]


class CardIn(BaseModel):
    subject_id: uuid.UUID
    front: ShortText
    back: LongText
    source_resource_id: uuid.UUID | None = None
    source_page: Annotated[int, Field(ge=1)] | None = None
    source_quote: Annotated[str, Field(max_length=1000)] = ""


class CardEdit(BaseModel):
    front: ShortText
    back: LongText


class CardOut(Out):
    id: uuid.UUID
    subject_id: uuid.UUID
    front: str
    back: str
    source_resource_id: uuid.UUID | None
    source_title: str
    source_page: int | None
    source_quote: str
    due_at: datetime


class DueCardOut(CardOut):
    next_intervals: dict[int, int]


class DueOut(BaseModel):
    total: int
    next_due_at: datetime | None
    cards: list[DueCardOut]


class ReviewIn(BaseModel):
    operation_id: uuid.UUID
    card_id: uuid.UUID
    rating: Annotated[int, Field(ge=1, le=4)]
    duration_ms: Annotated[int, Field(ge=0, le=86_400_000)] | None = None


class ReviewOut(BaseModel):
    card_id: uuid.UUID
    rating: int
    due_at: datetime
    duplicate: bool


class DayCount(BaseModel):
    day: date
    reviews: int


class SubjectProgress(BaseModel):
    subject_id: uuid.UUID
    name: str
    cards: int
    never_reviewed: int
    due: int


class ProgressOut(BaseModel):
    total_reviews: int
    reviews_by_day: list[DayCount]
    recall_attempts: int
    recall_successes: int
    subjects: list[SubjectProgress]


class UsageOut(BaseModel):
    ai_responses_today: int
    ai_responses_limit: int
    storage_bytes: int
    storage_limit: int
