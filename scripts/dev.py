"""Run all of MarginOwl locally without Docker: PostgreSQL, a Redis-compatible queue, API, worker and web app.

Data lives in ~/.marginowl (override with MARGINOWL_HOME), outside the repository and any synced folder.
"""

import argparse
import os
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

import pixeltable_pgserver
import psycopg
from fakeredis import TcpFakeServer

ROOT = Path(__file__).resolve().parents[1]
API = ROOT / "services" / "api"
HOME = Path(os.environ.get("MARGINOWL_HOME", Path.home() / ".marginowl"))


def start_database() -> tuple[pixeltable_pgserver.PostgresServer, str]:
    server = pixeltable_pgserver.get_server(HOME / "postgres")
    with psycopg.connect(server.get_uri(), autocommit=True) as conn:
        if not conn.execute("select 1 from pg_database where datname = 'marginowl'").fetchone():
            conn.execute("create database marginowl")
    return server, server.get_uri("marginowl").replace("postgresql://", "postgresql+psycopg://", 1)


def dev_secret() -> str:
    path = HOME / "dev-auth-secret"
    if not path.exists():
        path.write_text(secrets.token_urlsafe(48))
    return path.read_text()


def stop(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    if os.name == "nt":  # terminate() would leave the grandchildren of pnpm and dramatiq running
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True, check=False)
    else:
        process.terminate()
    process.wait(timeout=15)


def _process_start(pid: int) -> str | None:
    """Returns a stable start-time identity for `pid`, or None if the process is gone."""
    try:
        if sys.platform == "linux":
            stat = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
            return stat.rsplit(")", 1)[1].split()[19]
        if os.name == "nt":
            out = subprocess.run(
                [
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
        out = subprocess.run(
            ["ps", "-o", "lstart=", "-p", str(pid)], capture_output=True, text=True, check=False, timeout=5
        )
        return out.stdout.strip() or None if out.returncode == 0 else None
    except (OSError, IndexError, subprocess.SubprocessError):
        return None


def _is_reader(pid: int) -> bool:
    """Checks whether `pid` is a legacy MarginOwl reader process (`python -m app.ingest`)."""
    try:
        if sys.platform == "linux":
            args = Path(f"/proc/{pid}/cmdline").read_bytes().decode("utf-8", errors="ignore").split("\0")
            return "-m" in args and "app.ingest" in args
        if os.name == "nt":
            out = subprocess.run(
                [
                    "powershell",
                    "-NoProfile",
                    "-Command",
                    f"(Get-CimInstance Win32_Process -Filter 'ProcessId={pid}').CommandLine",
                ],
                capture_output=True,
                text=True,
                check=False,
                timeout=5,
            )
            line = out.stdout.strip() if out.returncode == 0 else ""
            return "-m" in line and "app.ingest" in line
        out = subprocess.run(
            ["ps", "-o", "args=", "-p", str(pid)], capture_output=True, text=True, check=False, timeout=5
        )
        line = out.stdout.strip() if out.returncode == 0 else ""
        return "-m" in line and "app.ingest" in line
    except (OSError, subprocess.SubprocessError):
        return False


def _group_alive(pgid: int) -> bool:
    if os.name == "nt":
        return False
    try:
        os.killpg(pgid, 0)  # type: ignore[attr-defined]
        return True
    except ProcessLookupError:
        return False


def stop_readers() -> None:
    """Stops any detached document reader process groups left from an earlier run."""
    readers = HOME / "readers"
    if not readers.is_dir():
        return
    for marker in readers.iterdir():
        if not marker.name.isdigit():
            continue
        pid = int(marker.name)
        try:
            recorded = marker.read_text(encoding="utf-8").strip()
        except OSError:
            marker.unlink(missing_ok=True)
            continue
        if recorded:
            current = _process_start(pid)
            if current is not None and current != recorded:
                # Leader PID was reused by an unrelated process; never signal it.
                marker.unlink(missing_ok=True)
                continue
            if current is None and (os.name == "nt" or not _group_alive(pid)):
                marker.unlink(missing_ok=True)
                continue
        elif not _is_reader(pid):
            marker.unlink(missing_ok=True)
            continue
        stopped = True
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(pid)], capture_output=True, check=False)
            stopped = _process_start(pid) is None
        else:
            try:
                os.killpg(pid, signal.SIGKILL)  # type: ignore[attr-defined]
            except ProcessLookupError:
                pass
            stopped = False
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                try:
                    os.killpg(pid, 0)  # type: ignore[attr-defined]
                except ProcessLookupError:
                    stopped = True
                    break
                time.sleep(0.05)
        if not stopped:
            sys.exit(f"Could not stop earlier reader process {pid}.")
        marker.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web-port", default="3000")
    parser.add_argument("--api-port", default="8000")
    parser.add_argument("--redis-port", type=int, default=6399)
    parser.add_argument("--no-web", action="store_true")
    parser.add_argument("--web-command", choices=["dev", "start"], default="dev")
    parser.add_argument("--index", nargs=argparse.REMAINDER, help="run a command of app.vector_index on this data")
    parser.add_argument("--files", nargs=argparse.REMAINDER, help="run app.orphans on this data")
    args = parser.parse_args()

    HOME.mkdir(parents=True, exist_ok=True)
    server = None
    database_url = os.environ.get("MARGINOWL_DATABASE_URL")
    if database_url is None:
        server, database_url = start_database()
    if args.index is not None or args.files is not None:
        command = ["app.vector_index", *args.index] if args.index is not None else ["app.orphans", *args.files]
        env = os.environ | {
            "MARGINOWL_DATABASE_URL": database_url,
            "MARGINOWL_DEV_AUTH_SECRET": dev_secret(),
            "MARGINOWL_STORAGE_DIR": str(HOME / "files"),
        }
        try:
            sys.exit(subprocess.run([sys.executable, "-m", *command], cwd=API, env=env, check=False).returncode)
        finally:
            if server is not None:
                server.cleanup()  # stops PostgreSQL only when nobody else uses it
    queue = TcpFakeServer(("127.0.0.1", args.redis_port), server_type="redis")
    queue.daemon_threads = True
    threading.Thread(target=queue.serve_forever, daemon=True).start()

    env = os.environ | {
        "MARGINOWL_DATABASE_URL": database_url,
        "MARGINOWL_REDIS_URL": f"redis://127.0.0.1:{args.redis_port}/0",
        "MARGINOWL_DEV_AUTH_SECRET": dev_secret(),
        "MARGINOWL_STORAGE_DIR": str(HOME / "files"),
        "MARGINOWL_API_URL": f"http://127.0.0.1:{args.api_port}",
        "PYTHONUNBUFFERED": "1",
    }
    processes: list[subprocess.Popen] = []
    try:
        python = [sys.executable, "-m"]
        subprocess.run([*python, "alembic", "upgrade", "head"], cwd=API, env=env, check=True)
        stop_readers()
        requeue = "from app.worker import requeue_unfinished; requeue_unfinished()"
        subprocess.run([sys.executable, "-c", requeue], cwd=API, env=env, check=True)
        uvicorn = ["uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", args.api_port]
        # The default of 5 seconds equals the web server's own, so it could reuse a connection that was just closed.
        uvicorn += ["--timeout-keep-alive", "75"]
        processes.append(subprocess.Popen([*python, *uvicorn], cwd=API, env=env))
        worker = ["dramatiq", "app.worker", "--processes", "1", "--threads", "4"]
        processes.append(subprocess.Popen([*python, *worker], cwd=API, env=env))
        if not args.no_web:
            node = shutil.which("node") or "node"
            web = ROOT / "apps" / "web"
            next_bin = next(p for p in (web, ROOT) if (p / "node_modules/next/dist/bin/next").exists())
            command = [node, str(next_bin / "node_modules/next/dist/bin/next"), args.web_command]
            # Loopback only: development sign-in has no password, so other devices on the network must not reach it.
            command += ["-H", "localhost", "-p", args.web_port]
            processes.append(subprocess.Popen(command, cwd=web, env=env))
            print(f"\nMarginOwl: http://localhost:{args.web_port}  (Ctrl+C stops everything)\n", flush=True)
        while all(p.poll() is None for p in processes):
            time.sleep(0.5)
        sys.exit("A process stopped unexpectedly. See the output above.")
    except KeyboardInterrupt:
        print("Stopping MarginOwl")
    finally:
        for process in reversed(processes):
            stop(process)
        stop_readers()
        if server is not None:
            server.cleanup()


if __name__ == "__main__":
    main()
