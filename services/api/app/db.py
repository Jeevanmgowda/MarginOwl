from collections.abc import Iterator

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.config import get_settings

# Requests wait for their turn to open a session, without using a thread. If they waited for a connection instead,
# they could take every thread, and the requests that hold the connections could never finish.
MAX_SESSIONS = 30  # below the 40 default worker threads, leaving threads free for cleanup and streaming saves
# A request uses one connection at a time, so there is one for each session. Only 5 stay open when idle.
engine = create_engine(get_settings().database_url, pool_pre_ping=True, pool_size=5, max_overflow=MAX_SESSIONS - 5)
SessionLocal = sessionmaker(engine, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    with SessionLocal() as session:
        yield session
