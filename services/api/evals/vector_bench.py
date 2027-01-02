"""Measures vector search on made-up vectors in a database that is created for it and dropped afterwards.

    uv run python -m evals.vector_bench [--students 20] [--chunks 20000] [--searches 200]

Set TEST_QDRANT_URL to a disposable Qdrant server to measure that as well. Made-up vectors say how fast an index is,
and how much of the exact answer it finds. They say nothing about how good real embeddings are.
"""

import argparse
import json
import os
import random
import statistics
import time
import uuid
from pathlib import Path

import psycopg

DIMENSIONS = 1536


def database() -> tuple[str, str]:
    if url := os.environ.get("TEST_DATABASE_URL"):
        return url, f"marginowl_bench_{uuid.uuid4().hex[:8]}"
    import pixeltable_pgserver

    folder = Path.home() / ".marginowl" / "test-postgres"
    return pixeltable_pgserver.get_server(folder).get_uri(), f"marginowl_bench_{uuid.uuid4().hex[:8]}"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--students", type=int, default=20)
    parser.add_argument("--chunks", type=int, default=20_000)
    parser.add_argument("--searches", type=int, default=200)
    args = parser.parse_args()
    admin, name = database()
    base = admin.rpartition("/")[0]
    for key in [k for k in os.environ if k.startswith("MARGINOWL_")]:
        del os.environ[key]
    os.environ |= {
        "MARGINOWL_DATABASE_URL": f"{base}/{name}".replace("postgresql://", "postgresql+psycopg://", 1),
        "MARGINOWL_DEV_AUTH_SECRET": "x" * 40,
        "MARGINOWL_EMBEDDING_MODEL": "made-up",
        "MARGINOWL_EMBEDDING_API_KEY": "unused",
    }
    if qdrant_url := os.environ.get("TEST_QDRANT_URL"):
        os.environ |= {"MARGINOWL_QDRANT_URL": qdrant_url, "MARGINOWL_QDRANT_PREFIX": f"bench_{uuid.uuid4().hex[:6]}"}
    with psycopg.connect(admin, autocommit=True) as conn:
        conn.execute(f"create database {name}")
    try:
        run(args, f"{base}/{name}", bool(qdrant_url))
    finally:
        from app.db import engine

        engine.dispose()
        with psycopg.connect(admin, autocommit=True) as conn:
            conn.execute(f"drop database {name} with (force)")


def run(args: argparse.Namespace, url: str, with_qdrant: bool) -> None:
    import numpy as np  # type: ignore[import-not-found]  # pyrefly: ignore[missing-import]
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import event

    from app.config import get_settings
    from app.db import SessionLocal, engine
    from app.vectors import Scope, nearest

    command.upgrade(Config(Path(__file__).parents[1] / "alembic.ini"), "head")
    rng = np.random.default_rng(7)
    random.seed(7)
    # Students share topics, as they do when they take the same course. That is the hard case for an index that
    # looks at everybody's text first and picks out one student's afterwards.
    topics = rng.normal(size=(200, DIMENSIONS))
    share = rng.dirichlet(np.full(args.students, 0.6))
    students = [(uuid.uuid4(), uuid.uuid4(), uuid.uuid4()) for _ in range(args.students)]
    sizes = [max(30, int(s * args.chunks)) for s in share]
    vectors = {}
    started = time.perf_counter()
    with psycopg.connect(url) as conn:
        for (user, subject, resource), size in zip(students, sizes, strict=True):
            conn.execute("insert into profiles (id, email) values (%s, %s)", (user, f"{user.hex}@example.com"))
            conn.execute("insert into subjects (id, user_id, name) values (%s, %s, 'S')", (subject, user))
            conn.execute(
                "insert into resources (id, user_id, subject_id, title, storage_key, size_bytes, sha256, status)"
                " values (%s, %s, %s, 'T', %s, 1, %s, 'ready')",
                (resource, user, subject, resource.hex, resource.hex),
            )
            rows = topics[rng.integers(len(topics), size=size)] + rng.normal(scale=0.9, size=(size, DIMENSIONS))
            rows = (rows / np.linalg.norm(rows, axis=1, keepdims=True)).astype(np.float32)
            ids = [uuid.uuid4() for _ in range(size)]
            vectors[user] = (ids, rows)
            copy = (
                "copy resource_chunks (id, user_id, resource_id, position, page_number, content, embedding,"
                " embedding_model) from stdin"
            )
            with conn.cursor() as cur, cur.copy(copy) as out:
                for i, (chunk, row) in enumerate(zip(ids, rows, strict=True)):
                    vector = "[" + ",".join(f"{x:.6f}" for x in row) + "]"
                    out.write_row((chunk, user, resource, i, i // 3 + 1, "Made up", vector, "made-up"))
        conn.commit()
        conn.execute("analyze")
        conn.commit()
        version = conn.execute("select extversion from pg_extension where extname = 'vector'").fetchone()
        size_mb = conn.execute("select pg_relation_size('ix_resource_chunks_embedding') / 1048576").fetchone()
    result = {
        "chunks": sum(sizes),
        "students": args.students,
        "largest and smallest student": [max(sizes), min(sizes)],
        "pgvector": version[0] if version else "",
        "load and index seconds": round(time.perf_counter() - started, 1),
        "pgvector index MB": size_mb[0] if size_mb else 0,
    }

    def make_search(student: tuple[uuid.UUID, uuid.UUID, uuid.UUID]) -> tuple[Scope, list[float], set[uuid.UUID]]:
        user, _, resource = student
        query = topics[rng.integers(len(topics))] + rng.normal(scale=0.9, size=DIMENSIONS)
        ids, rows = vectors[user]
        exact = np.argsort(-(rows @ (query / np.linalg.norm(query))))[:20]
        return Scope(user, (resource,)), query.tolist(), {ids[i] for i in exact}

    searches = [make_search(random.choice(students)) for _ in range(args.searches)]  # noqa: S311

    statements = 0

    @event.listens_for(engine, "before_cursor_execute")
    def count(*_: object) -> None:
        nonlocal statements
        statements += 1

    def measure(backend: str, searches: list[tuple[Scope, list[float], set[uuid.UUID]]]) -> dict[str, object]:
        nonlocal statements
        get_settings().vector_backend = backend  # type: ignore[assignment]
        times, recalls, short = [], [], 0
        with SessionLocal() as db:
            for scope, query, _ in searches[:20]:
                nearest(db, scope, query, 20)  # warms up
            statements = 0
            for scope, query, exact in searches:
                begin = time.perf_counter()
                found = nearest(db, scope, query, 20)
                times.append((time.perf_counter() - begin) * 1000)
                recalls.append(len(exact & {c for c, _ in found}) / len(exact))
                short += len(found) < len(exact)
        times.sort()
        return {
            "recall of the exact 20": round(statistics.mean(recalls), 3),
            "worst recall": round(min(recalls), 3),
            "searches with too few results": short,
            "p50 ms": round(times[len(times) // 2], 1),
            "p95 ms": round(times[int(len(times) * 0.95)], 1),
            "SQL statements per search": round(statements / len(searches), 1),
        }

    largest = students[sizes.index(max(sizes))]
    most = [make_search(largest) for _ in range(50)]
    result["pgvector search"] = measure("pgvector", searches)
    result["pgvector, largest student"] = measure("pgvector", most)
    with psycopg.connect(url) as conn:
        scope, query, _ = most[0]
        plan = conn.execute(
            "explain select id from resource_chunks where user_id = %s and resource_id = %s"
            " and embedding_model = 'made-up' order by embedding <=> %s::vector limit 20",
            (scope.user_id, scope.resource_ids[0], str(query)),
        ).fetchall()
        # Not the line about sorting, which has the whole vector in it.
        result["pgvector plan, largest student"] = [line for (line,) in plan if "Scan" in line]
    if with_qdrant:
        from app import qdrant, vector_index

        failed = False
        try:
            get_settings().vector_backend = "qdrant"
            begin = time.perf_counter()
            while vector_index.drain():
                pass
            if vector_index.status()["waiting"]:
                raise SystemExit("The copy did not finish")
            result["qdrant index seconds"] = round(time.perf_counter() - begin, 1)
            result["qdrant ready after seconds"] = round(qdrant.wait_until_ready(), 1)
            result["qdrant search"] = measure("qdrant", searches)
            result["qdrant, largest student"] = measure("qdrant", most)
        except BaseException:
            failed = True
            raise
        finally:
            try:
                for collection in qdrant.collections():
                    qdrant.drop(collection)
            except Exception:
                if not failed:
                    raise
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
