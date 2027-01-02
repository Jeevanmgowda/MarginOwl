"""Background jobs. Run with: dramatiq app.worker"""

import gc
import logging
import sys
import threading
import time
import uuid

import dramatiq
from dramatiq.brokers.redis import RedisBroker
from sqlalchemy import select, update

from app import ingest, vector_index
from app.config import get_settings
from app.db import SessionLocal
from app.models import Resource

log = logging.getLogger(__name__)
broker = RedisBroker(url=get_settings().redis_url)
dramatiq.set_broker(broker)
SWEEP = 60  # seconds


class IndexSweep(dramatiq.Middleware):
    """Looks for index work now and then, because a message can get lost and a failed job has to wait its turn."""

    def after_worker_boot(self, broker: dramatiq.Broker, worker: dramatiq.Worker) -> None:
        if vector_index.enabled():
            threading.Thread(target=self.sweep, daemon=True).start()

    def sweep(self) -> None:
        while True:
            enqueue_index()
            time.sleep(SWEEP)


class MemoryLimit(dramatiq.Middleware):
    """A hostile file can unpack to far more than its size. Then one job fails, and not the whole machine."""

    def after_process_boot(self, broker: dramatiq.Broker) -> None:
        if (megabytes := get_settings().worker_memory_mb) and sys.platform == "linux":
            import resource

            resource.setrlimit(resource.RLIMIT_AS, (megabytes * 1024**2,) * 2)


broker.add_middleware(IndexSweep())
broker.add_middleware(MemoryLimit())


@dramatiq.actor(max_retries=0, time_limit=10 * 60 * 1000)
def process_resource(resource_id: str) -> None:
    rid = uuid.UUID(resource_id)
    try:
        ingest.process(rid)
    except MemoryError:
        gc.collect()
        ingest.mark_interrupted(rid, "This file needed too much memory to read. Try a smaller file.")
        raise
    enqueue_index()


@dramatiq.actor(max_retries=0, time_limit=10 * 60 * 1000)
def update_index() -> None:
    if vector_index.drain():
        enqueue_index()  # there may be more, and an upload gets its turn in between


def enqueue_index() -> None:
    """PostgreSQL remembers the work, so a lost message only delays it until the next sweep."""
    if not vector_index.enabled():
        return
    try:
        update_index.send()
    except dramatiq.errors.ConnectionError:
        log.warning("Could not reach the job queue for the search index")


def enqueue(resource_id: uuid.UUID) -> bool:
    """Call only after the resource row is committed, or the worker may not find it."""
    try:
        process_resource.send(str(resource_id))
        return True
    except dramatiq.errors.ConnectionError:
        log.exception("Could not reach the job queue")
        return False


def requeue_unfinished() -> None:
    """The local queue lives in memory, so the dev launcher re-sends unfinished work on start."""
    with SessionLocal() as db:
        # Whoever was reading these is gone, and only queued documents are taken.
        db.execute(update(Resource).where(Resource.status == "processing").values(status="queued"))
        db.commit()
        for resource_id in db.scalars(select(Resource.id).where(Resource.status == "queued")):
            enqueue(resource_id)
