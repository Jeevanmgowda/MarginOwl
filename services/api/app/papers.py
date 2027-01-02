"""What past exam papers ask about. AI lists the questions, and only those whose text is on the page are kept."""

import re
import unicodedata
import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import delete, select

from app import ai
from app.auth import Db, User
from app.mastery import concept_key
from app.models import Concept, Paper, Resource, ResourcePage
from app.owned import owned
from app.prompts import PAPER
from app.retrieval import retrieve
from app.suggestions import parse_items
from app.tutor import reserve_ai, save_usage

router = APIRouter(tags=["study"])
MAX_CHARS = 40_000
MAX_QUESTIONS = 100
LISTED_TOPICS = 100


class Place(BaseModel):
    resource_id: uuid.UUID
    title: str
    page: int


class PaperQuestion(BaseModel):
    page: int
    number: Annotated[str, StringConstraints(strip_whitespace=True, max_length=20)] = ""
    quote: Annotated[str, StringConstraints(strip_whitespace=True, min_length=10, max_length=400)]
    marks: Annotated[float, Field(ge=0, le=1000)] | None = None
    kind: Literal["choice", "short", "long", "problem"]
    topic: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    found: Place | None = None  # where the student's own documents cover the topic


class PaperOut(BaseModel):
    resource_id: uuid.UUID
    subject_id: uuid.UUID
    title: str
    questions: list[PaperQuestion]
    left_out: int
    pages_read: int
    page_count: int


class TopicOut(BaseModel):
    """A topic of one subject, counted over all its papers."""

    subject_id: uuid.UUID
    topic: str
    papers: int
    questions: int
    marks: float  # the sum of those that are printed
    without_marks: int
    found: Place | None


class PapersOut(BaseModel):
    papers: list[PaperOut]
    topics: list[TopicOut]  # those in the most papers first


def _plain(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


@router.get("/papers")
def list_papers(user: User, db: Db) -> PapersOut:
    rows = db.execute(
        select(Paper, Resource)
        .join(Resource, Resource.id == Paper.resource_id)
        .where(Paper.user_id == user.id)
        .order_by(Resource.created_at)
    ).all()
    # A document can be deleted, or turn out to be a paper itself, after a question was matched with it.
    places = {p.resource_id for p, _ in rows}
    usable = set(db.scalars(select(Resource.id).where(Resource.user_id == user.id))) - places
    out = PapersOut(papers=[], topics=[])
    topics: dict[tuple[uuid.UUID, str], TopicOut] = {}
    for paper, resource in rows:
        questions = [PaperQuestion.model_validate(q) for q in paper.questions]
        counted = set()
        for q in questions:
            if q.found and q.found.resource_id not in usable:
                q.found = None
            key = (resource.subject_id, concept_key(q.topic))
            topic = topics.setdefault(
                key,
                TopicOut(
                    subject_id=resource.subject_id,
                    topic=q.topic,
                    papers=0,
                    questions=0,
                    marks=0,
                    without_marks=0,
                    found=None,
                ),
            )
            topic.papers += key not in counted
            counted.add(key)
            topic.questions += 1
            topic.marks += q.marks or 0
            topic.without_marks += q.marks is None
            topic.found = topic.found or q.found
        out.papers.append(
            PaperOut(
                resource_id=resource.id,
                subject_id=resource.subject_id,
                title=resource.title,
                questions=questions,
                left_out=paper.left_out,
                pages_read=paper.pages_read,
                page_count=resource.page_count or 0,
            )
        )
    out.topics = sorted(topics.values(), key=lambda t: (-t.papers, -t.marks, -t.questions, t.topic.casefold()))
    return out


@router.post("/papers/{resource_id}", status_code=204)
def read_paper(resource_id: uuid.UUID, user: User, db: Db) -> None:
    """Find the questions of a paper. Doing it again replaces what was found before."""
    resource = owned(db, Resource, resource_id, user.id)
    if resource.status not in ("ready", "partial"):
        raise HTTPException(409, "This document is not ready yet.")
    if not ai.configured():
        raise HTTPException(409, "Reading past papers needs an AI provider, and none is configured.")
    pages: dict[int, str] = {}
    room = MAX_CHARS
    stored = select(ResourcePage.page_number, ResourcePage.text).where(ResourcePage.resource_id == resource.id)
    for number, text in db.execute(stored.order_by(ResourcePage.page_number)):
        if len(text) > room:
            break  # a whole page or none, so that no question is cut in half
        pages[number], room = text, room - len(text)
    if not any(pages.values()):
        raise HTTPException(422, "The first page is too long to read as a paper, or has no text.")

    others = select(Paper).join(Resource, Resource.id == Paper.resource_id).where(Paper.user_id == user.id)
    papers = list(
        db.scalars(others.where(Resource.subject_id == resource.subject_id, Paper.resource_id != resource.id))
    )
    names = [q["topic"] for p in papers for q in p.questions]
    concepts = select(Concept.name).where(Concept.subject_id == resource.subject_id, Concept.merged_into_id.is_(None))
    names += db.scalars(concepts.order_by(Concept.created_at.desc()).limit(LISTED_TOPICS))
    known = "\n".join(list(dict.fromkeys(names))[:LISTED_TOPICS]).replace("</", "< /")
    blocks = [f'<page number="{n}">\n{t.replace("</page", "< /page")}\n</page>' for n, t in pages.items() if t]
    content = "\n\n".join([*blocks, f"<known_topics>\n{known}\n</known_topics>"])
    messages: list[Any] = [{"role": "user", "content": content}]

    usage_id = reserve_ai(db, user.id)
    db.commit()  # releases the lock on the profile before the slow call
    usage = ai.Usage()
    try:
        reply = "".join(ai.stream_answer(PAPER, messages, usage))
    except ai.AIError as e:
        raise HTTPException(502, str(e)) from e
    finally:
        save_usage(usage_id, usage)

    questions: list[PaperQuestion] = []
    left_out = 0
    for q in parse_items(reply, PaperQuestion):
        text = _plain(pages.get(q.page, ""))
        if _plain(q.quote) not in text or len(questions) == MAX_QUESTIONS:
            left_out += 1
            continue
        if q.marks is not None and not any(
            float(m.group()) == q.marks for m in re.finditer(r"(?<![\d.])\d+(?:\.\d+)?(?![\d.]*\d)", text)
        ):
            q.marks = None  # not printed there
        q.found = None
        questions.append(q)
    if not questions:
        raise HTTPException(422, "No exam questions were found in this document.")

    documents = list(
        db.scalars(
            select(Resource.id).where(
                Resource.user_id == user.id,
                Resource.subject_id == resource.subject_id,
                Resource.status.in_(["ready", "partial"]),
                Resource.id.not_in([resource.id, *(p.resource_id for p in papers)]),
            )
        )
    )
    places: dict[str, Place | None] = {}
    for q in questions if documents else []:
        key = concept_key(q.topic)
        if key not in places:
            evidence = retrieve(db, user.id, documents, q.topic)
            best = evidence.passages[0] if evidence.status == "strong" and evidence.passages else None
            places[key] = (
                Place(resource_id=best.resource_id, title=best.resource_title, page=best.page_number) if best else None
            )
        q.found = places[key]
    # The document may have been deleted during the slow call.
    owned(db, Resource, resource_id, user.id, lock=True)
    db.merge(
        Paper(
            resource_id=resource_id,
            user_id=user.id,
            questions=[q.model_dump(mode="json") for q in questions],
            left_out=left_out,
            pages_read=len(pages),
        )
    )
    db.commit()


@router.delete("/papers/{resource_id}", status_code=204)
def forget_paper(resource_id: uuid.UUID, user: User, db: Db) -> None:
    """The document stays in the library."""
    owned(db, Resource, resource_id, user.id)
    db.execute(delete(Paper).where(Paper.resource_id == resource_id))
    db.commit()
