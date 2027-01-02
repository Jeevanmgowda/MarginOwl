"""Finds the passages closest in meaning. PostgreSQL decides what a student may see, whichever index is asked."""

import logging
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

from sqlalchemy import ColumnElement, exists, select
from sqlalchemy.orm import Session

from app import qdrant
from app.config import get_settings
from app.models import IndexJob, Resource, ResourceChunk

log = logging.getLogger(__name__)
Candidate = tuple[uuid.UUID, float]  # a chunk, and its cosine similarity from -1 to 1


@dataclass(frozen=True)
class Scope:
    """What one signed-in student asked to search. The server works it out, never the browser."""

    user_id: uuid.UUID
    resource_ids: tuple[uuid.UUID, ...]
    only: tuple[ColumnElement[bool], ...] = ()  # such as one chapter

    def conditions(self) -> list[ColumnElement[bool]]:
        chunk = ResourceChunk
        return [chunk.user_id == self.user_id, chunk.resource_id.in_(self.resource_ids), *self.only]


def _postgres(
    db: Session, scope: Scope, vector: list[float], limit: int, among: list[uuid.UUID] | None = None
) -> list[Candidate]:
    chunk = ResourceChunk
    distance = chunk.embedding.cosine_distance(vector)
    query = select(chunk.id, distance).where(
        *scope.conditions(),
        chunk.embedding.is_not(None),
        chunk.embedding_model == get_settings().embedding_model,
    )
    if among is not None:
        # Sorted here, because asking the database to sort could make it use the index and miss some of them.
        rows = db.execute(query.where(chunk.id.in_(among))).all()
        return sorted(((chunk_id, 1 - d) for chunk_id, d in rows), key=lambda c: -c[1])[:limit]
    return [(chunk_id, 1 - d) for chunk_id, d in db.execute(query.order_by(distance).limit(limit))]


class Fallback(Exception):
    """Why the second index was not used. Only fixed words, because it is logged."""


def _covered(db: Session, scope: Scope) -> bool:
    """Whether the second index has the current text of every document in this search."""
    job = IndexJob
    current = exists().where(
        job.resource_id == Resource.id,
        job.done_generation == job.generation,
        job.collection == qdrant.collection(),
    )
    has_text = exists().where(ResourceChunk.resource_id == Resource.id)
    missing = select(Resource.id).where(Resource.id.in_(scope.resource_ids), has_text, ~current)
    return db.scalar(missing.limit(1)) is None


def _qdrant(db: Session, scope: Scope, vector: list[float], limit: int) -> list[Candidate]:
    if not _covered(db, scope):
        raise Fallback("stale")
    chunk_ids = list(db.scalars(select(ResourceChunk.id).where(*scope.conditions()))) if scope.only else None
    if chunk_ids == []:
        return []
    try:
        ids = qdrant.search(scope.user_id, scope.resource_ids, chunk_ids, vector, limit)
    except qdrant.Unavailable as e:
        raise Fallback("unavailable") from e
    # Only suggestions so far. This checks owner, scope and model again, and works out the similarity itself.
    found = _postgres(db, scope, vector, limit, among=ids)
    if len(found) < len(set(ids)):
        raise Fallback("dropped")
    if len(found) < limit:
        chunk = ResourceChunk
        more = db.scalar(
            select(chunk.id)
            .where(
                *scope.conditions(),
                chunk.embedding.is_not(None),
                chunk.embedding_model == get_settings().embedding_model,
                chunk.id.not_in(ids),
            )
            .limit(1)
        )
        if more is not None:
            raise Fallback("short")
    return found


_shadow = ThreadPoolExecutor(1, thread_name_prefix="vector-shadow")
_shadow_slot = threading.BoundedSemaphore(1)


def _compare(
    user_id: uuid.UUID,
    resource_ids: tuple[uuid.UUID, ...],
    chunk_ids: list[uuid.UUID] | None,
    vector: list[float],
    expected: list[uuid.UUID],
    limit: int,
) -> None:
    started = time.perf_counter()
    try:
        ids = qdrant.search(user_id, resource_ids, chunk_ids, vector, limit)
        shared = len(set(ids) & set(expected))
        _report("shadow", "compared", started, expected=len(expected), shared=shared, extra=len(ids) - shared)
    except qdrant.Unavailable:
        _report("shadow", "unavailable", started)
    finally:
        _shadow_slot.release()


def _report(backend: str, outcome: str, started: float, **counts: int) -> None:
    """Counts and times only. Never the question, text, vectors or ids."""
    numbers = "".join(f" {name}={value}" for name, value in counts.items())
    ms = (time.perf_counter() - started) * 1000
    log.info("vector search backend=%s outcome=%s ms=%.1f%s", backend, outcome, ms, numbers)


def nearest(db: Session, scope: Scope, vector: list[float], limit: int) -> list[Candidate]:
    """The closest passages, best first. A problem with the second index never reaches the student."""
    if not scope.resource_ids:
        return []
    backend = get_settings().vector_backend
    started = time.perf_counter()
    if backend == "qdrant":
        try:
            found = _qdrant(db, scope, vector, limit)
            _report("qdrant", "used", started, found=len(found))
            return found
        except Fallback as reason:
            _report("qdrant", f"fallback-{reason}", started)
    found = _postgres(db, scope, vector, limit)
    if backend == "shadow" and _shadow_slot.acquire(blocking=False):
        submitted = False
        try:
            if _covered(db, scope):
                # One at a time and after the answer is known, so a slow second index cannot slow a student down.
                chunk_ids = (
                    list(db.scalars(select(ResourceChunk.id).where(*scope.conditions()))) if scope.only else None
                )
                expected = [chunk_id for chunk_id, _ in found]
                _shadow.submit(_compare, scope.user_id, scope.resource_ids, chunk_ids, vector, expected, limit)
                submitted = True
        finally:
            if not submitted:
                _shadow_slot.release()
    return found
