"""Background jobs. Run with: dramatiq app.worker"""

import logging
import uuid

import dramatiq
from dramatiq.brokers.redis import RedisBroker
from sqlalchemy import select

from app import ingest
from app.config import get_settings
from app.db import SessionLocal
from app.models import Resource

log = logging.getLogger(__name__)
dramatiq.set_broker(RedisBroker(url=get_settings().redis_url))


@dramatiq.actor(max_retries=0, time_limit=10 * 60 * 1000)
def process_resource(resource_id: str) -> None:
    ingest.process(uuid.UUID(resource_id))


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
        for resource_id in db.scalars(select(Resource.id).where(Resource.status.in_(["queued", "processing"]))):
            enqueue(resource_id)
