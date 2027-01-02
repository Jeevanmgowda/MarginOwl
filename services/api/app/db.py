from collections.abc import Iterator

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.config import get_settings

# Requests wait for their turn to open a session, without using a thread. If they waited for a connection instead,
# they could take every thread, and the requests that hold the connections could never finish.
MAX_SESSIONS = 30  # below the 40 default worker threads, leaving threads free for cleanup and streaming saves
# A request uses one connection at a time, so there is one for each session. They open when they are first needed and
# stay open, because opening one for a request and closing it again made reads take seconds with 20 students.
engine = create_engine(get_settings().database_url, pool_pre_ping=True, pool_size=MAX_SESSIONS, max_overflow=0)
SessionLocal = sessionmaker(engine, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    with SessionLocal() as session:
        yield session
