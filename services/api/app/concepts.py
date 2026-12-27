"""What a student changes about their concepts: a better name, two that are the same, and what has to come first."""

import uuid

from fastapi import APIRouter, HTTPException
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app import schemas as s
from app.auth import Db, User
from app.mastery import answers_by_concept, concept_detail, concept_key
from app.misconceptions import find
from app.misconceptions import join as join_misconceptions
from app.models import Concept, ConceptNeed, Misconception, QuizQuestion, Subject
from app.owned import owned

router = APIRouter(prefix="/learning/concepts", tags=["learning"])
Edges = set[tuple[uuid.UUID, uuid.UUID]]  # the first needs the second


def _known(db: Session, concept_id: uuid.UUID, user_id: uuid.UUID) -> Concept:
    """Only concepts with an answer. Another one could give away a quiz that was not taken yet."""
    concept = owned(db, Concept, concept_id, user_id)
    # Changes to one subject wait for each other, so two of them cannot make a loop together.
    db.execute(select(Subject.id).where(Subject.id == concept.subject_id).with_for_update())
    db.refresh(concept)
    if concept.merged_into_id is not None or not answers_by_concept(db, user_id, concept_id):
        raise HTTPException(404, "Concept not found")
    return concept


def makes_loop(edges: Edges, concept: uuid.UUID, needs: uuid.UUID) -> bool:
    waiting, seen = [needs], set()
    while waiting:
        at = waiting.pop()
        if at == concept:
            return True
        if at not in seen:
            seen.add(at)
            waiting += [b for a, b in edges if a == at]
    return False


def _edges(db: Session, user_id: uuid.UUID) -> Edges:
    rows = db.execute(select(ConceptNeed.concept_id, ConceptNeed.needs_id).where(ConceptNeed.user_id == user_id))
    return {(a, b) for a, b in rows}


@router.put("/{concept_id}/definition")
def define_concept(concept_id: uuid.UUID, body: s.DefinitionIn, user: User, db: Db) -> s.ConceptDetailOut:
    concept = _known(db, concept_id, user.id)
    concept.definition = body.definition
    db.commit()
    return concept_detail(db, user.id, concept_id)


@router.put("/{concept_id}")
def rename_concept(concept_id: uuid.UUID, body: s.ConceptIn, user: User, db: Db) -> s.ConceptDetailOut:
    concept = _known(db, concept_id, user.id)
    name = " ".join(body.name.split())
    key, old_key, old_name = concept_key(name), concept.key, concept.name
    if key != old_key:
        taken = db.scalar(select(Concept).where(Concept.subject_id == concept.subject_id, Concept.key == key))
        if taken and taken.merged_into_id != concept.id:
            raise HTTPException(409, "That name is taken. If you see it under Progress, join the two instead.")
        if taken:
            db.delete(taken)  # it goes back to one of its earlier names
            db.flush()
    concept.name, concept.key = name, key
    db.flush()
    if key != old_key:
        # A later quiz may still use the old name, and must not make a second concept of it.
        old = Concept(user_id=user.id, subject_id=concept.subject_id, name=old_name, key=old_key)
        old.merged_into_id = concept.id
        db.add(old)
    db.execute(update(QuizQuestion).where(QuizQuestion.concept_id == concept.id).values(concept=name))
    db.commit()
    return concept_detail(db, user.id, concept_id)


@router.post("/{concept_id}/join")
def join_concepts(concept_id: uuid.UUID, body: s.JoinIn, user: User, db: Db) -> s.ConceptDetailOut:
    """Moves everything to the other concept. The name stays behind as another name for it."""
    concept, into = _known(db, concept_id, user.id), _known(db, body.into, user.id)
    if concept.id == into.id or concept.subject_id != into.subject_id:
        raise HTTPException(422, "Choose another concept of the same subject.")
    if concept.definition and concept.definition != into.definition:
        combined = "\n\n".join(filter(None, [into.definition, concept.definition]))
        if len(combined) > 4000:
            raise HTTPException(409, "Shorten the definitions to 4,000 characters combined before joining.")
        into.definition = combined
    concept.definition = ""
    seen = find(db, user.id)  # before the questions move
    moved = update(QuizQuestion).where(QuizQuestion.concept_id == concept.id)
    db.execute(moved.values(concept_id=into.id, concept=into.name))
    same = {m.key: m for m in db.scalars(select(Misconception).where(Misconception.concept_id == into.id))}
    for m in db.scalars(select(Misconception).where(Misconception.concept_id == concept.id)).all():
        if m.key in same:
            # An idea that was never chosen has no say in whether the other one stays dismissed.
            if m.id not in seen:
                m.dismissed_at = same[m.key].dismissed_at
            elif same[m.key].id not in seen:
                same[m.key].dismissed_at = m.dismissed_at
            join_misconceptions(db, m, same[m.key])
        else:
            m.concept_id = into.id
    edges = _edges(db, user.id)
    db.execute(delete(ConceptNeed).where(ConceptNeed.user_id == user.id))
    kept: Edges = {e for e in edges if concept.id not in e}
    for a, b in sorted(edges - kept):
        a, b = (into.id if x == concept.id else x for x in (a, b))
        if not makes_loop(kept, a, b):
            kept.add((a, b))
    db.add_all(ConceptNeed(concept_id=a, needs_id=b, user_id=user.id) for a, b in kept)
    db.execute(update(Concept).where(Concept.merged_into_id == concept.id).values(merged_into_id=into.id))
    concept.merged_into_id = into.id
    db.commit()
    return concept_detail(db, user.id, into.id)


@router.put("/{concept_id}/needs")
def set_needs(concept_id: uuid.UUID, body: s.NeedsIn, user: User, db: Db) -> s.ConceptDetailOut:
    concept = _known(db, concept_id, user.id)
    before = _edges(db, user.id)
    edges = {e for e in before if e[0] != concept.id}
    for needs_id in dict.fromkeys(body.needs):
        # One that is linked already may have lost its answers with a deleted quiz.
        linked = (concept.id, needs_id) in before
        needed = owned(db, Concept, needs_id, user.id) if linked else _known(db, needs_id, user.id)
        if needed.subject_id != concept.subject_id:
            raise HTTPException(422, "Choose concepts of the same subject.")
        if makes_loop(edges, concept.id, needed.id):
            raise HTTPException(409, f"“{needed.name}” already needs “{concept.name}”, so it cannot come first.")
    db.execute(delete(ConceptNeed).where(ConceptNeed.concept_id == concept.id))
    db.add_all(ConceptNeed(concept_id=concept.id, needs_id=n, user_id=user.id) for n in dict.fromkeys(body.needs))
    db.commit()
    return concept_detail(db, user.id, concept_id)
