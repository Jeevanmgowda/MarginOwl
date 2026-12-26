"""Text from web pages that a student keeps in a subject, and finding a selection in their own documents."""

import uuid

from fastapi import APIRouter, HTTPException
from sqlalchemy import select

from app import schemas as s
from app.auth import Db, User
from app.extension import AnyUser, Connection
from app.models import Resource, SavedPassage, Subject
from app.owned import owned
from app.retrieval import CHAPTER_REF, retrieve, topic_terms

router = APIRouter(tags=["passages"])
SHOWN = 5


@router.post("/passages", status_code=201)
def save_passage(body: s.PassageIn, user: AnyUser, db: Db) -> s.SavedPassageOut:
    owned(db, Subject, body.subject_id, user.id, lock=True)  # a repeated request waits, then finds the first one's row
    values = {**body.model_dump(), "source_title": body.source_title or body.source_url}
    same = {k: values[k] for k in ("subject_id", "text", "source_url")}
    passage = db.scalar(select(SavedPassage).filter_by(user_id=user.id, **same).limit(1))
    if passage is None:
        passage = SavedPassage(user_id=user.id, **values)
        db.add(passage)
    db.commit()
    return s.SavedPassageOut.model_validate(passage)


@router.get("/passages")
def list_passages(user: User, db: Db, subject_id: uuid.UUID | None = None) -> list[s.SavedPassageOut]:
    query = select(SavedPassage).where(SavedPassage.user_id == user.id).order_by(SavedPassage.created_at.desc())
    if subject_id:
        query = query.where(SavedPassage.subject_id == subject_id)
    return [s.SavedPassageOut.model_validate(p) for p in db.scalars(query)]


@router.delete("/passages/{passage_id}", status_code=204)
def delete_passage(passage_id: uuid.UUID, user: User, db: Db) -> None:
    db.delete(owned(db, SavedPassage, passage_id, user.id))
    db.commit()


@router.post("/extension/search")
def search_documents(body: s.SelectionIn, connection: Connection, db: Db) -> s.FoundOut:
    """Where the student's own documents speak about a selection. Uses no AI answer, and gives only short quotes."""
    if not connection.can_search:
        raise HTTPException(403, "Reconnect the extension to allow searching your documents.")
    readable = select(Resource.id).where(
        Resource.user_id == connection.user_id, Resource.status.in_(["ready", "partial"])
    )
    resources = list(db.scalars(readable))
    if not resources:
        return s.FoundOut(documents=0, status="none", passages=[])
    # A chapter number on a web page says nothing about the chapters of these documents.
    text = CHAPTER_REF.sub(" ", body.text[:400])
    found = retrieve(db, connection.user_id, resources, text)
    # The quote of a passage that only matches by its chapter title would look unrelated.
    passages = [p for p in found.passages if not p.heading_only]
    # Nobody reads these through as the AI does, so one that shares a single word like "time" has to go.
    # shortcut: counts words, which also drops a passage found by meaning alone, revisit when embeddings are used
    stems = topic_terms(db, text)
    hits = [sum(stem in p.content.lower() for stem in stems) for p in passages]
    shown = [p for p, n in zip(passages, hits, strict=True) if n * 2 >= max(hits)][:SHOWN]
    return s.FoundOut(
        documents=len(resources),
        status=found.status if shown else "none",  # type: ignore[arg-type]
        passages=[s.FoundPassageOut.model_validate(p) for p in shown],
    )
