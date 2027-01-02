import re
import uuid
from datetime import date, datetime
from typing import Annotated, Literal, Self
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, EmailStr, Field, StringConstraints, field_validator, model_validator


def _limit(max_length: int) -> StringConstraints:
    return StringConstraints(strip_whitespace=True, min_length=1, max_length=max_length)


Name = Annotated[str, _limit(120)]
ShortText = Annotated[str, _limit(2000)]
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
    text_recognition: bool  # for scans and photos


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
    recall_target: Annotated[float, Field(ge=0.7, le=0.97)] = 0.9


class MeOut(ProfileIn):
    id: uuid.UUID
    email: str
    onboarded_at: datetime | None
    is_admin: bool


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
    file_version: str
    page_count: int | None
    waiting_pages: int = 0  # still to be recognised on another day
    can_retry: bool = False
    last_page: int
    last_opened_at: datetime | None
    created_at: datetime


class PositionIn(BaseModel):
    page: Annotated[int, Field(ge=1)]


class ReadingIn(BaseModel):
    page: Annotated[int, Field(ge=1)]
    seconds: Annotated[int, Field(ge=1, le=600)]  # the reader sends long visits in parts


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


class DeckEdit(BaseModel):
    name: Name


class DeckIn(DeckEdit):
    subject_id: uuid.UUID


class DeckOut(Out):
    id: uuid.UUID
    subject_id: uuid.UUID
    name: str
    card_count: int = 0
    due_count: int = 0


CardKind = Literal[
    "basic",
    "reverse",
    "cloze",
    "multiple_choice",
    "formula",
    "code",
    "comparison",
    "application",
    "explanation",
]
BLANK = re.compile(r"\[\[[^\[\]]*[^\[\]\s][^\[\]]*\]\]")


class CardContent(BaseModel):
    kind: CardKind = "basic"
    front: ShortText
    back: Annotated[str, StringConstraints(strip_whitespace=True, max_length=8000)] = ""
    hint: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] = ""
    choices: Annotated[list[Annotated[str, _limit(500)]], Field(max_length=5)] = []

    @model_validator(mode="after")
    def check_kind(self) -> Self:
        if self.kind == "cloze":
            if not BLANK.search(self.front):
                raise ValueError("Put double square brackets around at least one word to hide, such as [[deadlock]].")
        elif not self.back and self.kind != "image":  # there the picture is the answer
            raise ValueError("Write an answer.")
        if self.kind == "multiple_choice":
            self.choices = [" ".join(c.split()) for c in self.choices]
            options = {" ".join(c.split()).casefold() for c in (self.back, *self.choices)}
            if not self.choices or len(options) <= len(self.choices):
                raise ValueError("Give at least one wrong choice. All the choices must be different.")
        elif self.choices:
            raise ValueError("Only multiple-choice cards have choices.")
        return self


def web_address(value: str) -> str:
    """It becomes a link, so nothing but a web address may get through."""
    try:
        url = urlsplit(value)
    except ValueError:
        raise ValueError("The address of the page is not valid.") from None
    if url.scheme not in ("http", "https") or not url.hostname:
        raise ValueError("The address of the page must start with http:// or https://.")
    # The part after ":~:" only makes a browser mark some text.
    return url._replace(fragment=url.fragment.split(":~:", 1)[0]).geturl()


class CardIn(CardContent):
    subject_id: uuid.UUID
    deck_id: uuid.UUID | None = None
    suggestion_id: uuid.UUID | None = None  # approves this suggestion, and takes the source from it
    source_resource_id: uuid.UUID | None = None
    source_page: Annotated[int, Field(ge=1)] | None = None
    source_quote: Annotated[str, Field(max_length=1000)] = ""
    source_url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] | None = None
    # Only for a web page. The title of a document comes from the document.
    source_title: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] | None = None

    @model_validator(mode="after")
    def check_source(self) -> Self:
        if self.source_url:
            if self.source_resource_id or self.suggestion_id:
                raise ValueError("A card has one source, a document or a web page.")
            self.source_url = web_address(self.source_url)
        return self


class Box(BaseModel):
    """A part of a picture, as shares of its width and height."""

    x: Annotated[float, Field(ge=0, le=1)]
    y: Annotated[float, Field(ge=0, le=1)]
    w: Annotated[float, Field(ge=0.01, le=1)]
    h: Annotated[float, Field(ge=0.01, le=1)]

    @model_validator(mode="after")
    def check_inside(self) -> Self:
        if self.x + self.w > 1.001 or self.y + self.h > 1.001:
            raise ValueError("Every box has to be inside the picture.")
        return self


class LabelledBox(Box):
    label: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] = ""


class Picture(BaseModel):
    id: uuid.UUID
    width: int
    height: int
    boxes: list[Box]  # all of them are covered
    box: int  # the one this card asks about


class CardEdit(CardContent):
    # Required, so an edit that leaves one out cannot reset it.
    kind: CardKind | Literal["image"]  # type: ignore[assignment]
    hint: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]
    choices: Annotated[list[Annotated[str, _limit(500)]], Field(max_length=5)]
    deck_id: uuid.UUID | None


class SuggestionOut(Out):
    id: uuid.UUID
    subject_id: uuid.UUID
    deck_id: uuid.UUID | None
    kind: CardKind
    front: str
    back: str
    hint: str
    choices: list[str]
    source_resource_id: uuid.UUID | None
    source_title: str
    source_page: int | None
    source_quote: str


class PartIn(BaseModel):
    """The part of a document that cards or a quiz are written from."""

    resource_id: uuid.UUID
    scope: Literal["resource", "chapter", "page", "topic"] = "resource"
    page_number: Annotated[int, Field(ge=1)] | None = None
    topic: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] = ""

    @model_validator(mode="after")
    def check_scope(self) -> Self:
        if self.scope in ("chapter", "page") and self.page_number is None:
            raise ValueError("Enter a page number.")
        if self.scope == "topic" and not self.topic:
            raise ValueError("Enter a topic.")
        return self


class SuggestIn(PartIn):
    deck_id: uuid.UUID | None = None
    count: Annotated[int, Field(ge=1, le=20)] = 10


class SuggestOut(BaseModel):
    covered: bool  # false when the document has nothing on the topic or page, so no AI was used
    suggestions: list[SuggestionOut]


class CardOut(SuggestionOut):
    kind: CardKind | Literal["image"]  # type: ignore[assignment]
    picture: Picture | None
    source_url: str
    due_at: datetime


class DueCardOut(CardOut):
    next_intervals: dict[int, int]


class DueOut(BaseModel):
    total: int
    next_due_at: datetime | None
    cards: list[DueCardOut]


class DayCards(BaseModel):
    day: date
    cards: int


class ReviewIn(BaseModel):
    operation_id: uuid.UUID
    card_id: uuid.UUID
    rating: Annotated[int, Field(ge=1, le=4)]
    duration_ms: Annotated[int, Field(ge=0, le=86_400_000)] | None = None
    # How long ago it happened, for a review made offline. An age is right even when the clock of the device is not.
    age_ms: Annotated[int, Field(ge=0, le=10**13)] = 0
    hint_used: bool = False


class PastReviewOut(BaseModel):
    reviewed_at: datetime
    rating: int
    hint_used: bool
    due_at: datetime  # when it was planned to come back


class ForecastOut(BaseModel):
    days: list[DayCards]  # from today on
    later: int


class SkippedRow(BaseModel):
    row: int  # the line in the file
    reason: str


class ImportOut(BaseModel):
    saved: bool
    count: int  # cards added, or that would be
    first: list[CardContent]
    skipped: list[SkippedRow]
    note: str  # what an Anki package loses


class ReviewOut(BaseModel):
    card_id: uuid.UUID
    rating: int
    due_at: datetime
    duplicate: bool


QuizKind = Literal["multiple_choice", "written", "mixed"]


class Exam(BaseModel):
    date: date
    syllabus: Annotated[str, _limit(300)]
    difficulty: Literal["foundation", "standard", "advanced"]
    marks: Annotated[int, Field(ge=1, le=1000)]
    penalty: Annotated[float, Field(ge=0, le=100)]
    paper_id: uuid.UUID | None = None


class QuizIn(PartIn):
    exam: Exam | None = None
    count: Annotated[int, Field(ge=1, le=15)] = 10
    kind: QuizKind = "multiple_choice"
    written: Annotated[int, Field(ge=1, le=5)] | None = None  # how many of a mixed quiz need a written answer
    time_limit: Annotated[int, Field(ge=1, le=180)] | None = None  # in minutes

    @model_validator(mode="after")
    def check_count(self) -> Self:
        if self.exam and (not self.time_limit or (self.kind == "written" and self.exam.penalty)):
            raise ValueError("Exams need a time limit. Negative marking is for multiple choice only.")
        if self.kind == "written" and self.count > 5:
            raise ValueError("A quiz with written answers has at most 5 questions.")
        if (self.kind == "mixed") != (self.written is not None) or (self.written or 0) >= self.count:
            raise ValueError("A mixed exam needs at least one question of each kind.")
        return self


class QuizOut(Out):
    exam: Exam | None = None
    id: uuid.UUID
    subject_id: uuid.UUID
    title: str
    source_resource_id: uuid.UUID | None
    source_title: str
    kind: QuizKind
    time_limit: int | None
    question_count: int = 0
    attempts: int = 0
    last_attempt_id: uuid.UUID | None = None
    last_correct: int = 0


class QuizMadeOut(BaseModel):
    covered: bool  # false when the document has nothing on the topic or page, so no AI was used
    quiz: QuizOut | None  # empty when nothing usable came back


class QuestionOut(Out):
    """What a student sees before answering. The answer, its explanation and its source must never be added here."""

    id: uuid.UUID
    prompt: str
    options: list[str]


class QuizQuestionsOut(QuizOut):
    started: bool  # there is an attempt to go on with
    questions: list[QuestionOut]  # empty for a timed quiz that has not been started


class AnswerIn(BaseModel):
    question_id: uuid.UUID
    choice: Annotated[int, Field(ge=0)] | None = None
    text: Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000)] | None = None


class DraftIn(BaseModel):
    flags: Annotated[list[uuid.UUID], Field(max_length=100)] | None = None
    operation_id: uuid.UUID
    answers: Annotated[list[AnswerIn], Field(max_length=100)]


class DraftOut(BaseModel):
    flags: list[uuid.UUID]
    operation_id: uuid.UUID
    answers: list[AnswerIn]
    seconds_left: int | None  # empty without a time limit
    questions: list[QuestionOut]


class AttemptIn(BaseModel):
    operation_id: uuid.UUID
    answers: Annotated[list[AnswerIn], Field(max_length=100)]  # a question left out counts as unanswered


class PointOut(BaseModel):
    text: str
    met: bool | None  # empty until AI has marked the answer
    comment: str = ""


class ResultOut(QuestionOut):
    choice: int | None
    correct: bool | None  # empty for a written answer that is not marked
    correct_option: int | None
    text: str = ""  # what the student wrote
    answer: str = ""  # a good written answer
    points: list[PointOut] = []
    feedback: str = ""  # written by AI, about a written answer
    concept: str
    concept_id: uuid.UUID | None
    explanation: str
    source_page: int
    source_quote: str
    belief: str = ""  # the wrong idea behind the chosen option, when it was written down
    misconception_id: uuid.UUID | None = None


class AttemptOut(BaseModel):
    exam: Exam | None = None
    score: float | None = None
    id: uuid.UUID
    quiz_id: uuid.UUID
    subject_id: uuid.UUID
    title: str
    source_resource_id: uuid.UUID | None
    source_title: str
    kind: QuizKind
    submitted_at: datetime
    late: bool  # time ran out, so only what was saved before counts
    unmarked: bool  # written answers that AI has not marked yet
    retake: bool  # the student had already seen the answers
    results: list[ResultOut]


class ConceptOut(BaseModel):
    """Counts of real answers. Only the first try at a question counts, because its answer is shown afterwards."""

    id: uuid.UUID
    subject_id: uuid.UUID
    name: str
    answered: int
    correct: int
    skipped: int  # left blank on the first try
    repeats: int  # answers to a question already seen, which never count
    delayed_answered: int  # the part of `answered` that came a day or more after the concept was last seen
    delayed_correct: int
    estimate: float | None  # empty until there is enough evidence
    low: float | None  # the estimate is likely to be between low and high
    high: float | None
    delayed_from: datetime  # from then on, a new question counts as a delayed check
    source_resource_id: uuid.UUID | None  # the document of the latest quiz on it, when it still exists


class MapEdge(BaseModel):
    prerequisite: uuid.UUID
    concept: uuid.UUID


class MasteryOut(BaseModel):
    edges: list[MapEdge]
    model: str
    needed: int  # answers needed before there is an estimate
    concepts: list[ConceptOut]


EvidenceKind = Literal["first", "delayed", "repeat", "skipped"]


class EvidenceOut(BaseModel):
    quiz_id: uuid.UUID
    attempt_id: uuid.UUID
    submitted_at: datetime
    prompt: str
    kind: EvidenceKind
    correct: bool


class DefinitionIn(BaseModel):
    definition: Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000)]


class ConceptSource(BaseModel):
    resource_id: uuid.UUID
    title: str
    chapter: str
    page: int
    quote: str


class ConceptDetailOut(BaseModel):
    definition: str
    sources: list[ConceptSource]
    model: str
    needed: int
    concept: ConceptOut
    evidence: list[EvidenceOut]
    needs: list[uuid.UUID]  # concepts the student put first
    needed_by: list[uuid.UUID]


MisconceptionStatus = Literal["suspected", "confirmed", "practicing", "verified", "dismissed"]


class MisconceptionOut(BaseModel):
    id: uuid.UUID
    concept_id: uuid.UUID
    subject_id: uuid.UUID
    concept: str
    belief: str  # written by AI with the quiz, so it can be wrong about what the student thinks
    status: MisconceptionStatus
    chosen: int  # different questions on which the student chose this idea
    passed: int  # checks passed since it was last chosen
    passed_delayed: bool  # at least one of those came a day or more after the concept was last seen
    checks: int  # how many must be passed
    delayed_from: datetime
    source_resource_id: uuid.UUID | None  # empty when no document is left to write a check from


class SightingOut(BaseModel):
    attempt_id: uuid.UUID
    quiz_id: uuid.UUID
    submitted_at: datetime
    kind: EvidenceKind
    outcome: Literal["chosen", "right", "other", "skipped"]
    source_resource_id: uuid.UUID | None
    source_title: str
    result: ResultOut


class MisconceptionDetailOut(BaseModel):
    misconception: MisconceptionOut
    evidence: list[SightingOut]


class JoinIn(BaseModel):
    into: uuid.UUID


class ConceptIn(BaseModel):
    name: Annotated[str, _limit(120)]


class NeedsIn(BaseModel):
    needs: Annotated[list[uuid.UUID], Field(max_length=20)]


class ReasonIn(BaseModel):
    text: Annotated[str, _limit(1000)]


class ReasonOut(BaseModel):
    slip: bool
    belief: str  # empty when it was a slip


class ReasonConfirmIn(BaseModel):
    belief: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)]  # empty when it was a slip


class DismissIn(BaseModel):
    dismissed: bool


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


TaskKind = Literal["review", "check", "test", "study", "read"]
Importance = Literal["skip", "low", "normal", "high"]


class PlanTopicOut(BaseModel):
    """A chapter of a document, or a whole document that has no chapters, and what is known about it."""

    resource_id: uuid.UUID
    resource_title: str
    subject_id: uuid.UUID
    subject: str
    exam_date: date | None
    chapter: str  # empty when the topic is the whole document
    first_page: int
    last_page: int
    answered: int = 0  # first tries at questions from these pages
    correct: int = 0
    last_answered_on: date | None = None
    importance: Importance = "normal"
    moved_to: date | None = None
    done_on: date | None = None  # when the student said they had read it, which is no evidence of knowing it
    first_for: list[str] = []  # topics that build on this one, which is not known well enough yet


class PlanTaskOut(BaseModel):
    kind: TaskKind
    minutes: int  # a rough estimate
    cards: int = 0  # only for reviews
    questions: int = 0  # how many to ask for when a new quiz is made
    topic: PlanTopicOut | None = None  # empty for reviews
    misconception_id: uuid.UUID | None = None  # only for checks
    quiz_id: uuid.UUID | None = None  # a quiz on this topic that was made and not taken yet


class PlanDayOut(BaseModel):
    day: date
    minutes: int
    usual: int  # without a change to this one day
    used: int  # roughly what was done today, 0 on other days
    tasks: list[PlanTaskOut]


class LeftOutOut(BaseModel):
    topic: PlanTopicOut
    reason: Literal["no_room", "quiz_limit", "moved_past_exam", "later", "exam_passed", "skipped"]
    minutes: int = 0  # what it would still need when it does not fit before the exam


class PaceOut(BaseModel):
    """How long things take this student, or a rough guess until enough was measured."""

    card_seconds: int
    question_minutes: int
    page_seconds: int  # only means something once it was measured
    cards_measured: bool
    questions_measured: bool
    pages_measured: bool


class PlanOut(BaseModel):
    minutes: int | None  # the usual minutes a day. Without them there is no plan
    shortest: int  # the shortest day that has room for a new topic
    pace: PaceOut
    days: list[PlanDayOut]
    left_out: list[LeftOutOut]  # every topic that is not in the days shown, with the reason


class PlanTopicIn(BaseModel):
    """Everything the student decided about a topic. It replaces what was stored."""

    resource_id: uuid.UUID
    chapter: Annotated[str, StringConstraints(max_length=300)]
    importance: Importance = "normal"
    moved_to: date | None = None
    done_on: date | None = None


class PlanDayIn(BaseModel):
    minutes: Annotated[int, Field(ge=0, le=1440)] | None
    every_week: bool = False  # the same weekday in every week, and not only this day


ExtensionId = Annotated[str, Field(pattern=r"^[a-p]{32}$")]


class AllowExtensionIn(BaseModel):
    extension_id: ExtensionId
    challenge: Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{43}$")]  # the SHA-256 of a secret only the extension has
    expected_user_id: uuid.UUID | None = None


class AllowExtensionOut(BaseModel):
    redirect: str
    code: str


class ExtensionCodeIn(BaseModel):
    code: Annotated[str, Field(max_length=200)]
    verifier: Annotated[str, Field(min_length=43, max_length=128)]


class ExtensionTokenOut(BaseModel):
    token: str


class ExtensionAccountOut(BaseModel):
    email: str
    ai: Literal["none", "demo", "live"]


class ExtensionOut(Out):
    id: uuid.UUID
    created_at: datetime
    last_used_at: datetime | None


class SelectionIn(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
    title: Annotated[str, Field(max_length=300)] = ""


class PassageIn(BaseModel):
    subject_id: uuid.UUID
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
    source_url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""
    source_title: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] = ""

    @field_validator("source_url")
    @classmethod
    def check_url(cls, value: str) -> str:
        return web_address(value) if value else ""


class SavedPassageOut(Out):
    id: uuid.UUID
    subject_id: uuid.UUID
    text: str
    source_url: str
    source_title: str
    created_at: datetime


class FoundPassageOut(Out):
    resource_id: uuid.UUID
    resource_title: str
    page_number: int
    quote: str


class FoundOut(BaseModel):
    documents: int  # how many could be searched
    status: Literal["strong", "weak", "none"]
    passages: list[FoundPassageOut]


class UsageOut(BaseModel):
    ai_responses_today: int
    ai_responses_limit: int
    ai_cards_today: int
    ai_cards_limit: int
    ai_quizzes_today: int
    ai_quizzes_limit: int
    storage_bytes: int
    storage_limit: int
