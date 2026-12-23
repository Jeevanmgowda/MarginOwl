"""Hybrid retrieval: PostgreSQL full-text search plus pgvector, merged with reciprocal rank fusion."""

import logging
import math
import re
import uuid
from dataclasses import dataclass, field

import openai
from sqlalchemy import ColumnElement, String, cast, func, select
from sqlalchemy.dialects.postgresql import ARRAY, TSQUERY
from sqlalchemy.orm import Session

from app import ai
from app.config import get_settings
from app.models import Resource, ResourceChunk

log = logging.getLogger(__name__)

CANDIDATES = 20
MAX_PASSAGES = 8
RRF_K = 60
STRONG_COVERAGE = 0.5

# Words that say how to answer, not what about. Left in, they would match almost any page.
INSTRUCTION_WORDS = set(
    """explain explanation describe discuss tell teach show give write define definition meaning mean means
    summarise summarize summary overview simple simply simpler easy easier clearly briefly detail details detailed
    term terms language word words example examples analogy step steps difference differences different between
    compare comparison versus vs pdf document resource file material materials notes note book textbook slides page
    pages chapter unit module section topic topics concept concepts using use used uploaded upload mark marks answer
    question everything anything something need know learn understand understanding study please help want like also
    main key important english kannada hindi real world life ten five two one again more further about""".split()
)
CHAPTER_REF = re.compile(r"\b(?:chapter|unit|module|part|lecture)\s+(\d+|[ivxlc]+)\b", re.I)


@dataclass
class Passage:
    label: str
    chunk_id: uuid.UUID
    resource_id: uuid.UUID
    resource_title: str
    page_number: int
    heading: str
    content: str
    quote: str
    heading_only: bool = False  # the topic is in the chapter or section title, not in this text


@dataclass
class Evidence:
    status: str  # "strong", "weak" or "none"
    passages: list[Passage] = field(default_factory=list)
    missing_terms: list[str] = field(default_factory=list)


def topic_terms(db: Session, text: str) -> dict[str, str]:
    """Map each search lexeme to the word the student typed, without instruction words or stop words."""
    words = [
        w for w in dict.fromkeys(re.findall(r"[^\W_]+", text.lower())) if w not in INSTRUCTION_WORDS and len(w) > 1
    ][:40]
    if not words:
        return {}
    word = func.unnest(cast(words, ARRAY(String))).column_valued("word")
    lexemes = func.tsvector_to_array(func.to_tsvector("english", word))
    terms: dict[str, str] = {}
    for typed, found in db.execute(select(word, lexemes)):
        for lexeme in found:
            terms.setdefault(lexeme, typed)
    return terms


def pick_quote(content: str, terms: list[str], limit: int = 320) -> str:
    """The one or two neighbouring sentences that mention the topic most, copied verbatim."""
    sentences = re.split(r"(?<=[.!?])\s+", " ".join(content.split()))
    stems = [t[:-1] if len(t) > 4 else t for t in terms]

    def hits(sentence: str) -> int:
        words = re.findall(r"[^\W_]+", sentence.lower())
        return sum(any(w.startswith(stem) for w in words) for stem in stems)

    best = max(range(len(sentences)), key=lambda i: hits(sentences[i]))
    quote = sentences[best]
    if best + 1 < len(sentences) and len(quote) + len(sentences[best + 1]) < limit:
        quote += " " + sentences[best + 1]
    return quote if len(quote) <= limit else quote[:limit].rsplit(" ", 1)[0]


def _build(rows: list[tuple[ResourceChunk, str]], terms: list[str]) -> list[Passage]:
    return [
        Passage(
            f"P{i}",
            chunk.id,
            chunk.resource_id,
            title,
            chunk.page_number,
            chunk.heading,
            chunk.content,
            pick_quote(chunk.content, terms),
        )
        for i, (chunk, title) in enumerate(rows, start=1)
    ]


def _spread(items: list, n: int) -> list:
    """Up to n items, evenly spaced, so a chapter overview is not just its first pages."""
    return items if len(items) <= n else [items[i * len(items) // n] for i in range(n)]


def _chapter_at(db: Session, where: list[ColumnElement[bool]], page: int) -> str | None:
    return db.scalar(
        select(ResourceChunk.chapter)
        .where(*where, ResourceChunk.page_number <= page)
        .order_by(ResourceChunk.position.desc())
        .limit(1)
    )


def sample(
    db: Session, user_id: uuid.UUID, resource: Resource, *, chapter_of_page: int | None, used_pages: set[int]
) -> Evidence:
    """Passages from across a document or chapter, first from pages that have not been used yet."""
    chunk = ResourceChunk
    where: list[ColumnElement[bool]] = [chunk.user_id == user_id, chunk.resource_id == resource.id]
    if chapter_of_page is not None and (chapter := _chapter_at(db, where, chapter_of_page)):
        where.append(chunk.chapter == chapter)
    # Ids first, because each full row carries an embedding.
    found = db.execute(select(chunk.id, chunk.page_number).where(*where).order_by(chunk.position)).all()
    fresh = [chunk_id for chunk_id, page in found if page not in used_pages] or [chunk_id for chunk_id, _ in found]
    picked = select(chunk).where(chunk.id.in_(_spread(fresh, MAX_PASSAGES))).order_by(chunk.position)
    rows = [(c, resource.title) for c in db.scalars(picked)]
    return Evidence("strong" if rows else "none", _build(rows, []))


def retrieve(
    db: Session,
    user_id: uuid.UUID,
    resource_ids: list[uuid.UUID],
    question: str,
    *,
    page: int | None = None,
    chapter_of_page: int | None = None,
    selected_text: str = "",
    previous_question: str = "",
) -> Evidence:
    """`page` limits the search to one page; `chapter_of_page` limits it to the chapter containing that page."""
    chunk = ResourceChunk
    where: list[ColumnElement[bool]] = [chunk.user_id == user_id, chunk.resource_id.in_(resource_ids)]

    def fetch(*conditions: ColumnElement[bool]) -> list[tuple[ResourceChunk, str]]:
        query = select(chunk, Resource.title).join(Resource, Resource.id == chunk.resource_id)
        return [
            (c, title)
            for c, title in db.execute(query.where(*where, *conditions).order_by(chunk.resource_id, chunk.position))
        ]

    terms = topic_terms(db, f"{question} {selected_text[:400]}")

    if page is not None:
        rows = fetch(chunk.page_number == page)[:MAX_PASSAGES]
        return Evidence("strong" if rows else "none", _build(rows, list(terms)))

    if chapter_of_page is not None:
        if chapter := _chapter_at(db, where, chapter_of_page):
            where.append(chunk.chapter == chapter)
    elif ref := CHAPTER_REF.search(question):
        condition = chunk.chapter.op("~*")(rf"^\w+\s+{re.escape(ref[1])}\M")
        if db.scalar(select(func.count()).where(*where, condition)):
            where.append(condition)
            terms.pop(ref[1].lower(), None)
            chapter_of_page = 0  # from here on, treat it as a chapter-scoped question

    if not terms and chapter_of_page is not None:
        rows = _spread(fetch(), MAX_PASSAGES)
        return Evidence("strong" if rows else "none", _build(rows, []))
    if not terms and previous_question:
        terms = topic_terms(db, previous_question)  # "explain that more simply"
    if not terms:
        return Evidence("none")

    lexemes = list(terms)
    query = cast(" | ".join("'" + t.replace("'", "''") + "'" for t in lexemes), TSQUERY)
    in_text = cast(" | ".join("'" + t.replace("'", "''") + "':B" for t in lexemes), TSQUERY)  # B is body text
    lexical = db.execute(
        select(chunk.id, func.tsvector_to_array(chunk.tsv), chunk.tsv.op("@@")(in_text))
        .where(*where, chunk.tsv.op("@@")(query))
        .order_by(func.ts_rank_cd(chunk.tsv, query, 1).desc(), chunk.position)
        .limit(CANDIDATES)
    ).all()

    # Rare topic words matter more than common ones: matching only "process" is weak evidence for
    # "photosynthesis process".
    total = db.scalar(select(func.count()).where(*where)) or 0
    counts = {
        t: db.scalar(select(func.count()).where(*where, chunk.tsv.op("@@")(func.plainto_tsquery("simple", t)))) or 0
        for t in lexemes[:12]
    }
    weight = {t: math.log(1 + total / (n + 0.5)) for t, n in counts.items()}
    weight_sum = sum(weight.values()) or 1.0
    coverage = max((sum(weight.get(t, 0) for t in found) / weight_sum for _, found, _ in lexical), default=0.0)

    scores: dict[uuid.UUID, float] = {}
    for rank, (chunk_id, _, _) in enumerate(lexical, start=1):
        scores[chunk_id] = 1 / (RRF_K + rank)

    settings = get_settings()
    semantic_match = False
    if settings.embedding_model and settings.embedding_api_key:
        try:
            vector = ai._embed([question])[0]
            distance = chunk.embedding.cosine_distance(vector)
            nearest = db.execute(
                select(chunk.id, distance)
                .where(*where, chunk.embedding_model == settings.embedding_model)
                .order_by(distance)
                .limit(CANDIDATES)
            ).all()
            close = [cid for cid, d in nearest if 1 - d >= settings.min_vector_similarity]
            semantic_match = bool(close)
            for rank, chunk_id in enumerate(close, start=1):
                scores[chunk_id] = scores.get(chunk_id, 0) + 1 / (RRF_K + rank)
        except openai.OpenAIError:
            log.exception("Query embedding failed, using keyword search only")

    missing = [terms[t] for t, n in counts.items() if n == 0]
    if not scores:
        return Evidence("none", missing_terms=missing)
    top = sorted(scores, key=lambda cid: -scores[cid])[:MAX_PASSAGES]
    by_id = {c.id: (c, title) for c, title in fetch(chunk.id.in_(top))}
    strong = semantic_match or coverage >= STRONG_COVERAGE
    passages = _build([by_id[cid] for cid in top if cid in by_id], lexemes)
    heading_only = {chunk_id for chunk_id, _, direct in lexical if not direct}
    for passage in passages:
        passage.heading_only = passage.chunk_id in heading_only
    return Evidence("strong" if strong else "weak", passages, missing)
