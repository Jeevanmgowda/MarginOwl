"""Keeps the optional second search index equal to PostgreSQL, and the commands to run and check it.

    uv run python -m app.vector_index status
    uv run python -m app.vector_index backfill [--limit 100] [--yes]
    uv run python -m app.vector_index reconcile [--yes]
    uv run python -m app.vector_index cleanup [--yes]

A job does not say "add this" or "remove that". It says that a document changed, and whoever takes it makes Qdrant match
what PostgreSQL holds at that moment. So jobs can come late, twice or in the wrong order.
"""

import argparse
import logging
import threading
import time
import uuid
from collections import Counter
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import ColumnElement, and_, delete, exists, func, insert, or_, select, text, update
from sqlalchemy.orm import Session

from app import qdrant
from app.config import get_settings
from app.db import SessionLocal
from app.models import IndexJob, Resource, ResourceChunk

log = logging.getLogger(__name__)
LEASE = timedelta(minutes=2)  # longer than the slowest single call to Qdrant
BATCH = 64
ATTEMPTS = 10  # for adding. Removing is tried for as long as it takes
NEXT = text("nextval('index_jobs_generation')")
_running = threading.Lock()


def enabled() -> bool:
    return bool(get_settings().qdrant_url)


def _gone() -> ColumnElement[bool]:
    return ~exists().where(Resource.id == IndexJob.resource_id)


def _pending() -> ColumnElement[bool]:
    """The document is not in the second index the way PostgreSQL has it now."""
    job = IndexJob
    done = and_(job.done_generation == job.generation, job.collection == qdrant.collection())
    return func.coalesce(done, False).is_(False)


@dataclass
class Claim:
    resource_id: uuid.UUID
    generation: int
    lease: uuid.UUID
    gone: bool
    purged_at: datetime | None


def _claim(db: Session) -> Claim | None:
    job, now = IndexJob, datetime.now(UTC)
    removing = and_(_gone(), job.sent)
    wanted = removing
    if get_settings().vector_backend != "pgvector":
        wanted = or_(removing, and_(~_gone(), _pending(), job.attempts < ATTEMPTS))
    free = or_(job.lease_until.is_(None), job.lease_until < now)
    due = select(job).where(wanted, job.next_try_at <= now, free).order_by(job.next_try_at).limit(1)
    found = db.scalar(due.with_for_update(skip_locked=True))
    if found is None:
        db.rollback()
        return None
    gone = db.get(Resource, found.resource_id) is None
    found.lease, found.lease_until = uuid.uuid4(), now + LEASE
    found.sent = True  # saved before anything leaves, so a crash in between cannot hide it
    db.commit()
    return Claim(found.resource_id, found.generation, found.lease, gone, found.purged_at)


def _mine(claim: Claim) -> tuple[ColumnElement[bool], ...]:
    return IndexJob.resource_id == claim.resource_id, IndexJob.lease == claim.lease


def _renew(db: Session, claim: Claim) -> bool:
    later = update(IndexJob).where(*_mine(claim)).values(lease_until=datetime.now(UTC) + LEASE)
    still = db.execute(later.returning(IndexJob.generation)).scalar()
    db.commit()
    return still == claim.generation


def _copy(db: Session, claim: Claim) -> bool:
    chunk = ResourceChunk
    qdrant.ensure()
    mine = select(chunk.position, chunk.id, chunk.user_id, chunk.embedding).where(
        chunk.resource_id == claim.resource_id,
        chunk.embedding.is_not(None),
        chunk.embedding_model == get_settings().embedding_model,
    )
    after = -1
    while True:
        rows = db.execute(mine.where(chunk.position > after).order_by(chunk.position).limit(BATCH)).all()
        # No transaction stays open during a call, and nothing is sent for a job that somebody else has by now.
        if not _renew(db, claim):
            return False
        if not rows:
            break
        points = [(chunk_id, [float(x) for x in vector]) for _, chunk_id, _, vector in rows if vector is not None]
        qdrant.upsert(rows[0].user_id, claim.resource_id, claim.generation, points)
        after = rows[-1].position
    qdrant.prune(claim.resource_id, claim.generation)
    return True


def _finish(db: Session, claim: Claim, complete: bool) -> None:
    job = IndexJob
    if complete:
        done = update(job).where(*_mine(claim), job.generation == claim.generation)
        values = {
            "done_generation": claim.generation,
            "collection": qdrant.collection(),
            "attempts": 0,
            "lease": None,
            "lease_until": None,
        }
        if db.execute(done.values(**values).returning(job.resource_id)).scalar():
            db.commit()
            return
    # The document changed meanwhile, or somebody else took over. What was written may be old, so it is done again.
    again = update(job).where(job.resource_id == claim.resource_id)
    values = {"generation": NEXT, "next_try_at": datetime.now(UTC), "attempts": 0, "purged_at": None}
    kept = db.execute(again.values(**values).returning(job.resource_id)).scalar()
    if kept is None:  # removed for good while this was still writing, so it has to be removed once more
        db.execute(insert(job).values(resource_id=claim.resource_id, generation=NEXT, sent=True))
    db.execute(update(job).where(*_mine(claim)).values(lease=None, lease_until=None))
    db.commit()


def _purge(db: Session, claim: Claim) -> None:
    """Twice, one lease apart, so a writer that was still busy the first time cannot leave anything."""
    left = qdrant.purge(claim.resource_id)
    now = datetime.now(UTC)
    if claim.purged_at and now - claim.purged_at >= LEASE and not left:
        db.execute(delete(IndexJob).where(*_mine(claim), IndexJob.generation == claim.generation))
    else:
        first = now if left or claim.purged_at is None else claim.purged_at
        values = {"purged_at": first, "next_try_at": first + LEASE, "attempts": 0, "lease": None, "lease_until": None}
        db.execute(update(IndexJob).where(*_mine(claim), IndexJob.generation == claim.generation).values(**values))
    db.commit()


def work() -> str | None:
    """Does one job. Returns what happened, or nothing when no job is due."""
    with SessionLocal() as db:
        claim = _claim(db)
        if claim is None:
            return None
        try:
            if claim.gone:
                _purge(db, claim)
                return "removed"
            complete = _copy(db, claim)
            _finish(db, claim, complete)
            return "copied" if complete else "changed"
        except qdrant.Unavailable:
            db.rollback()
            job = db.get(IndexJob, claim.resource_id, with_for_update=True, populate_existing=True)
            if job and job.lease == claim.lease:
                job.attempts += 1
                wait = timedelta(seconds=min(3600, 5 * 2**job.attempts))
                job.next_try_at, job.lease, job.lease_until = datetime.now(UTC) + wait, None, None
            db.commit()
            return "failed"


def drain(jobs: int = 50, seconds: float = 30) -> int:
    """Does what is due, one drain at a time in each process, so reading uploads always has a thread left."""
    if not enabled() or not _running.acquire(blocking=False):
        return 0
    try:
        until, done = time.monotonic() + seconds, Counter[str]()
        while done.total() < jobs and time.monotonic() < until and (outcome := work()):
            done[outcome] += 1
            if outcome == "failed":
                break  # the others would most likely fail as well
        if done:
            log.info("vector index %s", " ".join(f"{name}={n}" for name, n in sorted(done.items())))
        return done.total() - done["failed"]
    finally:
        _running.release()


# --- Commands ---


def status() -> dict[str, object]:
    job, now = IndexJob, datetime.now(UTC)
    with SessionLocal() as db:

        def count(*where: ColumnElement[bool]) -> int:
            return db.scalar(select(func.count()).select_from(job).where(*where)) or 0

        oldest = db.scalar(select(func.min(job.changed_at)).where(or_(_pending(), _gone())))
        present = count(~_gone())
        return {
            "backend": get_settings().vector_backend,
            "collection": qdrant.collection() if get_settings().embedding_model else None,
            "documents": present,
            "copied": present - count(~_gone(), _pending()),
            "waiting": count(~_gone(), _pending(), job.attempts < ATTEMPTS),
            "given up": count(~_gone(), _pending(), job.attempts >= ATTEMPTS),
            "waiting to be removed": count(_gone()),
            "removals that failed so far": count(_gone(), job.attempts > 0),
            "oldest waiting, in seconds": round((now - oldest).total_seconds()) if oldest else 0,
        }


def backfill(limit: int, go: bool) -> dict[str, object]:
    """Copies vectors that PostgreSQL already has. It never asks an embedding provider for new ones."""
    chunk, job = ResourceChunk, IndexJob
    ours = and_(chunk.embedding.is_not(None), chunk.embedding_model == get_settings().embedding_model)
    current = qdrant.collection()
    missing = current not in qdrant.collections()
    with SessionLocal() as db:
        if go and missing:
            db.execute(
                update(job)
                .where(~_gone(), job.collection == current)
                .values(done_generation=None, collection=None, sent=False, attempts=0, next_try_at=datetime.now(UTC))
            )
            db.commit()
        need = or_(_pending(), job.collection == current) if missing else _pending()
        waiting = select(job.resource_id).where(~_gone(), need)
        here = chunk.resource_id.in_(waiting)
        report: dict[str, object] = {
            "documents waiting": db.scalar(select(func.count()).select_from(waiting.subquery())) or 0,
            "vectors to copy": db.scalar(select(func.count()).where(here, ours)) or 0,
            "passages without a vector of this model": db.scalar(select(func.count()).where(here, ~ours)) or 0,
        }
        if go:
            # Somebody asks for it now, so neither the limit nor the wait after a failure counts.
            db.execute(update(job).where(~_gone(), _pending()).values(attempts=0, next_try_at=datetime.now(UTC)))
            db.commit()
    if go:
        outcomes = Counter[str]()
        while outcomes.total() < limit and (outcome := work()):
            outcomes[outcome] += 1
            if outcome == "failed":
                break
        report["done now"] = dict(outcomes)
    return report


def reconcile(go: bool) -> dict[str, object]:
    """Compares both sides point by point. With `go`, whatever differs is copied or removed again."""
    chunk, job = ResourceChunk, IndexJob
    seen: Counter[uuid.UUID] = Counter()
    wrong: set[uuid.UUID] = set()
    unknown: Counter[uuid.UUID] = Counter()
    current = qdrant.collection()
    ours = chunk.embedding.is_not(None), chunk.embedding_model == get_settings().embedding_model
    with SessionLocal() as db:
        for name in qdrant.collections():
            for part in qdrant.points(name):
                query = select(chunk.id, chunk.resource_id).where(chunk.id.in_([c for c, _ in part]))
                if name == current:
                    query = query.where(*ours)
                rows = db.execute(query)
                known = {chunk_id: resource_id for chunk_id, resource_id in rows}
                db.commit()
                for chunk_id, resource_id in part:
                    if known.get(chunk_id) != resource_id:
                        unknown[resource_id] += 1
                    elif name == current:
                        seen[resource_id] += 1
        expected = select(chunk.resource_id, func.count()).where(*ours).group_by(chunk.resource_id)
        missing = 0
        for resource_id, n in db.execute(expected):
            if seen[resource_id] != n:
                missing += n - seen[resource_id]
                wrong.add(resource_id)
        report: dict[str, object] = {
            "vectors missing": missing,
            "vectors without a passage": unknown.total(),
            "documents to do again": len(wrong | set(unknown)),
        }
        if go:
            for resource_id in wrong | set(unknown):
                if db.get(Resource, resource_id) is None and db.get(job, resource_id) is None:
                    qdrant.purge(resource_id)
                    continue
                db.execute(
                    update(job)
                    .where(job.resource_id == resource_id)
                    .values(generation=NEXT, attempts=0, next_try_at=datetime.now(UTC))
                )
            db.commit()
            report["marked"] = True
    return report


def cleanup(go: bool) -> dict[str, object]:
    """Drops the collections of earlier models, or all of them once the second index is not used any more."""
    in_use = get_settings().vector_backend != "pgvector"
    names = [c for c in qdrant.collections() if not (in_use and c == qdrant.collection())]
    if go:
        for name in names:
            qdrant.drop(name)
        if not in_use:
            with SessionLocal() as db:
                # Nothing is left there, so there is nothing to remove, and a later start begins from zero.
                db.execute(delete(IndexJob).where(_gone()))
                db.execute(update(IndexJob).values(done_generation=None, collection=None, sent=False))
                db.commit()
    return {"collections": names, "dropped": go}


def main() -> None:
    parser = argparse.ArgumentParser(description="The optional second search index")
    parser.add_argument("command", choices=["status", "backfill", "reconcile", "cleanup"])
    parser.add_argument("--yes", action="store_true", help="do it, instead of only saying what would be done")
    parser.add_argument("--limit", type=int, default=100, help="documents for one backfill. Run it again to go on")
    args = parser.parse_args()
    if args.command != "status" and not enabled():
        parser.error("Set MARGINOWL_QDRANT_URL first.")
    if args.command == "backfill" and args.yes and get_settings().vector_backend == "pgvector":
        parser.error("Set MARGINOWL_VECTOR_BACKEND to shadow or qdrant first.")
    try:
        report = {
            "status": status,
            "backfill": lambda: backfill(args.limit, args.yes),
            "reconcile": lambda: reconcile(args.yes),
            "cleanup": lambda: cleanup(args.yes),
        }[args.command]()
    except qdrant.Unavailable:
        parser.exit(1, "Qdrant did not answer.\n")
    for name, value in report.items():
        print(f"{name}: {value}")
    if args.command != "status" and not args.yes:
        print("Nothing was changed. Add --yes to do it.")


if __name__ == "__main__":
    main()
