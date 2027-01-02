"""Background jobs. Run with: dramatiq app.worker"""

import logging
import os
import queue
import signal
import subprocess  # noqa: S404, the program is fixed, and the only argument is an id
import sys
import threading
import time
import uuid
from pathlib import Path

import dramatiq
from dramatiq.brokers.redis import RedisBroker
from sqlalchemy import func, select, update

from app import ingest, vector_index
from app.config import get_settings
from app.db import SessionLocal
from app.models import Resource

log = logging.getLogger(__name__)
broker = RedisBroker(url=get_settings().redis_url)
dramatiq.set_broker(broker)
SWEEP = 60  # seconds
READ_LIMIT = 10 * 60  # seconds
READER = [sys.executable, "-m", "app.ingest"]


class IndexSweep(dramatiq.Middleware):
    """Looks for index work and stuck or deferred documents, because a message can get lost or dropped."""

    def after_worker_boot(self, broker: dramatiq.Broker, worker: dramatiq.Worker) -> None:
        threading.Thread(target=self.sweep, daemon=True).start()

    def sweep(self) -> None:
        while True:
            enqueue_index()
            try:
                requeue_unfinished(stale_only=True)
            except Exception:
                log.exception("Could not check for unfinished documents")
            time.sleep(SWEEP)


class SpareReader(dramatiq.Middleware):
    """Keeps one reader waiting, because loading the libraries takes longer than reading a document."""

    def __init__(self) -> None:
        self.waiting: queue.SimpleQueue[subprocess.Popen[bytes]] = queue.SimpleQueue()
        self.on = False
        self._lock = threading.Lock()

    def after_worker_boot(self, broker: dramatiq.Broker, worker: dramatiq.Worker) -> None:
        with self._lock:
            self.on = True
        self.refill()

    def before_worker_shutdown(self, broker: dramatiq.Broker, worker: dramatiq.Worker) -> None:
        procs: list[subprocess.Popen[bytes]] = []
        with self._lock:
            self.on = False
            while True:
                try:
                    procs.append(self.waiting.get_nowait())
                except queue.Empty:
                    break
        for proc in procs:
            _stop_reader(proc)

    def refill(self) -> None:
        with self._lock:
            if self.on and self.waiting.empty():
                self.waiting.put(_start_reader())

    def take(self) -> subprocess.Popen[bytes]:
        """A reader for one document. Each one ends after it."""
        try:
            proc = self.waiting.get_nowait()
        except queue.Empty:
            return _start_reader()
        return proc if proc.poll() is None else _start_reader()


class MemoryLimit(dramatiq.Middleware):
    """A hostile file can unpack to far more than its size. Each process that reads a document inherits the limit."""

    def after_process_boot(self, broker: dramatiq.Broker) -> None:
        if (megabytes := get_settings().worker_memory_mb) and sys.platform == "linux":
            import resource

            resource.setrlimit(resource.RLIMIT_AS, (megabytes * 1024**2,) * 2)


broker.add_middleware(IndexSweep())
broker.add_middleware(MemoryLimit())
spare = SpareReader()
broker.add_middleware(spare)


def _start_reader() -> subprocess.Popen[bytes]:
    """In a process group of its own, so a timeout or shutdown stops descendants such as Tesseract too."""
    cmd = [*READER, str(READ_LIMIT)]
    if sys.platform == "win32":
        return subprocess.Popen(cmd, stdin=subprocess.PIPE, creationflags=subprocess.CREATE_NEW_PROCESS_GROUP)  # noqa: S603
    return subprocess.Popen(cmd, stdin=subprocess.PIPE, start_new_session=True)  # noqa: S603


def _kill_group(pid: int) -> None:
    if sys.platform == "win32":
        # taskkill /T fails once the reader PID has exited, so also stop any children whose ParentProcessId matches.
        script = (
            f"Get-CimInstance Win32_Process -Filter 'ParentProcessId={pid}' | "
            "ForEach-Object { taskkill /T /F /PID $_.ProcessId 2>$null | Out-Null }"
        )
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(pid)], capture_output=True, check=False)  # noqa: S603, S607
        subprocess.run(  # noqa: S603
            ["powershell", "-NoProfile", "-Command", script],  # noqa: S607
            capture_output=True,
            check=False,
            timeout=10,
        )
    else:
        try:
            os.killpg(pid, signal.SIGKILL)  # type: ignore[attr-defined]
        except ProcessLookupError:
            pass


def _stop_reader(proc: subprocess.Popen[bytes]) -> None:
    _kill_group(proc.pid)
    if proc.poll() is None:
        proc.wait()


def _readers_dir() -> Path:
    return get_settings().storage_dir.parent / "readers"


def _process_start(pid: int) -> str | None:
    """Returns a stable start-time identity for `pid`, or None if the process is gone."""
    try:
        if sys.platform == "linux":
            stat = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
            return stat.rsplit(")", 1)[1].split()[19]
        if sys.platform == "win32":
            out = subprocess.run(  # noqa: S603
                [  # noqa: S607
                    "powershell",
                    "-NoProfile",
                    "-Command",
                    f"(Get-Process -Id {pid} -ErrorAction Stop).StartTime.ToFileTimeUtc()",
                ],
                capture_output=True,
                text=True,
                check=False,
                timeout=5,
            )
            return out.stdout.strip() or None if out.returncode == 0 else None
        out = subprocess.run(  # noqa: S603
            ["ps", "-o", "lstart=", "-p", str(pid)],  # noqa: S607
            capture_output=True,
            text=True,
            check=False,
            timeout=5,
        )
        return out.stdout.strip() or None if out.returncode == 0 else None
    except (OSError, IndexError, subprocess.SubprocessError):
        return None


def _run_reader(rid: uuid.UUID, attempt: str) -> None:
    proc = spare.take()
    assert proc.stdin is not None  # noqa: S101, it was started with a pipe
    try:
        proc.stdin.write(f"{rid} {attempt}\n".encode())
        proc.stdin.close()
    except OSError:
        log.warning("A reader ended before it got its document")  # its exit code says so below
    marker = _readers_dir() / str(proc.pid)
    try:
        start = _process_start(proc.pid)
        if start:
            marker.parent.mkdir(parents=True, exist_ok=True)
            marker.write_text(start, encoding="utf-8")
    except OSError:
        pass
    try:
        code = proc.wait(timeout=READ_LIMIT)
    except BaseException:
        _stop_reader(proc)
        raise
    finally:
        marker.unlink(missing_ok=True)
    if code:
        _kill_group(proc.pid)
        raise subprocess.CalledProcessError(code, READER)


# Dramatiq cannot interrupt the wait for another process, so READ_LIMIT is the limit that counts.
@dramatiq.actor(max_retries=0, time_limit=(READ_LIMIT + 120) * 1000)
def process_resource(resource_id: str) -> None:
    """Reads the document in a process of its own, so a file that crashes or hangs it stops nothing else."""
    rid = uuid.UUID(resource_id)
    claim = ingest.claim(rid)
    if claim is None:
        return  # taken, deleted, or sent again below when another document of the student is done
    owner_id, claimed_at = claim
    attempt = uuid.uuid4().hex
    try:
        _run_reader(rid, attempt)
    except subprocess.TimeoutExpired:
        log.error("Reading document %s took too long", rid)
        ingest.mark_interrupted(rid, "This file took too long to read. Try a smaller file.", claimed_at)
    except (OSError, subprocess.CalledProcessError) as e:
        log.error("Reading document %s failed: %s", rid, e)
        # Keeps the message of a reader that could still write one.
        ingest.mark_interrupted(rid, "Something went wrong while reading this file. Try again.", claimed_at)
    finally:
        try:
            spare.refill()
        except OSError:
            log.exception("Could not start a spare document reader")
        ingest.cleanup_staged(rid, attempt)
        with SessionLocal() as db:
            waiting = (
                select(Resource.id)
                .where(Resource.user_id == owner_id, Resource.status == "queued")
                .order_by(Resource.created_at)
                .limit(get_settings().concurrent_documents)
            )
            for other in db.scalars(waiting).all():
                enqueue(other)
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


def requeue_unfinished(stale_only: bool = False) -> None:
    """Re-queues interrupted documents and re-sends queued work whose message may have been dropped."""
    with SessionLocal() as db:
        # On a local restart every reader is gone; in production only reclaim expired claims.
        stuck = Resource.status == "processing"
        if stale_only:
            stuck = stuck & (Resource.status_changed_at <= func.now() - ingest.STUCK_AFTER)
        db.execute(update(Resource).where(stuck).values(status="queued", status_changed_at=func.now()))
        db.commit()
        waiting = select(Resource.id).where(Resource.status == "queued").order_by(Resource.created_at)
        for resource_id in db.scalars(waiting).all():
            enqueue(resource_id)
