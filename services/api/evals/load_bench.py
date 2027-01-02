"""Measures how long reads take while several students with a full term of data use MarginOwl at once.

    uv run python -m evals.load_bench [--students 20] [--seconds 40]

The load: every student has 10 books of 300 pages, 1500 flashcards, 6000 reviews, 40 finished quizzes, 150 concepts
and 50 notes. All of them open one screen after the other and stay 1 to 3 seconds on each. The data is made up, in a
database that is created for it and dropped afterwards. The API runs in one process, as in `pnpm dev`. The numbers
depend on the computer, so compare them only with other runs on the same one.
"""

import argparse
import asyncio
import json
import os
import random
import socket
import statistics
import subprocess
import sys
import time
import uuid
from collections import defaultdict
from datetime import UTC, datetime, timedelta

import httpx
import psycopg
from psycopg import sql

from evals.vector_bench import database

TARGET_MS = 500
WARM_UP = 15  # seconds
WORDS = (
    "process memory page frame kernel thread schedule deadlock resource table query index cell protein energy enzyme "
    "theory market demand supply price signal circuit voltage current matrix vector function limit proof state event "
    "the of and a to in is that with for which each when from are by an not more than can because between"
).split()
# What the web app asks for when a screen opens. {r}, {q}, {c}, {n} are a document, a quiz, a concept and a note.
SCREENS = {
    "today": ["subjects", "resources", "reviews/due", "plan?tz=UTC", "learning/mastery", "learning/misconceptions"],
    "subject": ["subjects", "resources", "cards", "passages"],
    "reader": ["resources/{r}", "resources/{r}/marks", "resources/{r}/conversation", "cards"],
    "find in document": ["resources/{r}/search?q=deadlock"],
    "cards": ["cards", "decks", "subjects", "cards/suggestions"],
    "review": ["reviews/due", "reviews/forecast?tz=UTC"],
    "quizzes": ["quizzes", "subjects", "resources"],
    "quiz": ["quizzes/{q}"],
    "plan": ["plan?tz=UTC", "subjects"],
    "progress": ["progress?tz=UTC", "learning/mastery", "learning/misconceptions", "reviews/forecast?tz=UTC"],
    "concept": ["learning/concepts/{c}"],
    "week": ["progress/week?tz=UTC"],
    "notes": ["notes", "notes/{n}"],
    "search everything": ["study/search?q=deadlock", "study/search?q=zebra"],
    "exam forecast": ["study/forecast?tz=UTC"],
    "past papers": ["papers"],
    "settings": ["me", "usage", "me/extensions"],
}


def email(n: int) -> str:
    return f"load{n}@example.com"


def words(count: int) -> str:
    return " ".join(random.choices(WORDS, k=count))  # noqa: S311


def states(now: datetime) -> list[tuple[str, str, datetime, datetime]]:
    """Real scheduler states of cards with 4 reviews: before and after the last one, when it was, and when it is due."""
    from app import scheduling

    found = []
    for _ in range(200):
        at = now - timedelta(days=random.uniform(30, 110))  # noqa: S311
        before = after = scheduling.new_state(at)
        due = at
        for _ in range(4):
            if due > now:
                break
            before, at = after, due
            after, due = scheduling.review(before, random.choices((1, 2, 3, 4), (1, 2, 6, 2))[0], at)  # noqa: S311
        found.append((json.dumps(before), json.dumps(after), at, due))
    return found


def seed(url: str, students: int) -> None:
    random.seed(7)
    now = datetime.now(UTC)
    with psycopg.connect(url) as conn:
        conn.execute("create temp table texts (n int, body text)")
        conn.execute("create temp table states (n int, before jsonb, after jsonb, at timestamptz, due timestamptz)")
        with conn.cursor() as cur:
            cur.executemany("insert into texts values (%s, %s)", [(n, words(300)) for n in range(500)])
            cur.executemany(
                "insert into states values (%s, %s, %s, %s, %s)", [(n, *x) for n, x in enumerate(states(now))]
            )
        for n in range(students):
            user = uuid.uuid5(uuid.NAMESPACE_URL, f"marginowl-dev:{email(n)}")
            conn.execute(
                "insert into profiles (id, email, onboarded_at, daily_minutes) values (%s, %s, now(), 90)",
                (user, email(n)),
            )
            conn.execute("select set_config('load.user', %s, false)", (str(user),))
            conn.execute(SEED)
        conn.commit()
        conn.autocommit = True
        conn.execute("vacuum analyze")


SEED = """
create temp table me on commit drop as select current_setting('load.user')::uuid as id;
create temp table s on commit drop as select gen_random_uuid() id, n from generate_series(0, 4) n;
insert into subjects (id, user_id, name, exam_date)
    select s.id, me.id, 'Subject ' || n, current_date + 30 + n from s, me;
create temp table r on commit drop as
    select gen_random_uuid() id, n, (select id from s where s.n = b.n % 5) subject from generate_series(0, 9) b(n);
insert into resources (id, user_id, subject_id, title, storage_key, size_bytes, sha256, status, page_count)
    select r.id, me.id, subject, 'Book ' || n, r.id || '.pdf', 1000000, r.id, 'ready', 300 from r, me;
insert into resource_pages (resource_id, page_number, text)
    select r.id, p, body from r, generate_series(1, 300) p join texts t on true where t.n = (p * 7 + r.n * 31) % 500;
insert into resource_chunks (id, user_id, resource_id, position, page_number, chapter, heading, content)
    select gen_random_uuid(), me.id, resource_id, page_number, page_number, 'Chapter ' || (page_number - 1) / 20 + 1,
        'Section ' || page_number / 5, text from resource_pages join r on r.id = resource_id, me;
insert into highlights (id, user_id, resource_id, page_number, start, quote)
    select gen_random_uuid(), me.id, r.id, p * 9, 10, 'memory page' from r, me, generate_series(1, 30) p;
insert into reading_events (id, user_id, resource_id, page_number, seconds, read_at)
    select gen_random_uuid(), me.id, r.id, p, 60 + p % 90, now() - p * interval '12 hours'
    from r, me, generate_series(1, 150) p;
create temp table k on commit drop as select gen_random_uuid() id, n from generate_series(0, 1499) n;
insert into cards (id, user_id, subject_id, front, back, source_resource_id, source_title, source_page, source_quote,
        fsrs_state, due_at)
    select k.id, me.id, r.subject, left(body, 120), right(body, 200), r.id, 'Book', 1 + k.n % 300, left(body, 300),
        states.after, states.due
    from k join r on r.n = k.n % 10 join texts t on t.n = k.n % 500 join states on states.n = k.n % 200, me;
insert into review_events (id, user_id, card_id, operation_id, rating, duration_ms, state_before, state_after,
        scheduler_version, reviewed_at)
    select gen_random_uuid(), me.id, k.id, gen_random_uuid(), 1 + (k.n + i) % 4, 5000, before, after, 'made up',
        at - i * interval '9 days'
    from k join states on states.n = k.n % 200, me, generate_series(0, 3) i;
create temp table c on commit drop as
    select gen_random_uuid() id, n, (select id from s where s.n = b.n % 5) subject from generate_series(0, 149) b(n);
insert into concepts (id, user_id, subject_id, name, key)
    select c.id, me.id, subject, 'Idea ' || n, 'idea ' || n from c, me;
insert into concept_needs (concept_id, needs_id, user_id)
    select a.id, b.id, me.id from c a join c b on b.n = a.n - 5, me;
create temp table q on commit drop as
    select gen_random_uuid() id, gen_random_uuid() attempt, n from generate_series(0, 39) n;
insert into quizzes (id, user_id, subject_id, title, source_resource_id, source_title, created_at)
    select q.id, me.id, r.subject, 'Quiz ' || q.n, r.id, 'Book', now() - q.n * interval '2 days'
    from q join r on r.n = q.n % 10, me;
create temp table w on commit drop as
    select gen_random_uuid() id, q.id quiz, q.attempt, q.n * 10 + i as n, i from q, generate_series(0, 9) i;
insert into quiz_questions (id, user_id, quiz_id, position, prompt, options, correct_option, concept, concept_id,
        explanation, source_page, source_quote)
    select w.id, me.id, quiz, i, left(body, 150), '["one","two","three","four"]', 1, 'Idea', c.id, left(body, 200),
        1 + w.n % 300, left(body, 200)
    from w join c on c.n = w.n % 150 join texts t on t.n = w.n, me;
insert into misconceptions (id, user_id, concept_id, belief, key)
    select c.id, me.id, c.id, 'Wrong ' || n, 'wrong' from c, me;
insert into quiz_traps (question_id, option, user_id, misconception_id)
    select w.id, 0, me.id, c.id from w join c on c.n = w.n % 150, me;
insert into quiz_attempts (id, user_id, quiz_id, operation_id, submitted_at)
    select attempt, me.id, q.id, gen_random_uuid(), now() - n * interval '2 days' from q, me;
insert into quiz_answers (attempt_id, question_id, user_id, choice, correct)
    select attempt, w.id, me.id, w.n % 3, w.n % 3 = 1 from w, me;
insert into notes (id, user_id, subject_id, versions)
    select gen_random_uuid(), me.id, s.id, jsonb_agg(jsonb_build_object('subject_id', s.id, 'title', 'Note ' || t.n,
        'body', body || body,
        'links', '[]'::jsonb, 'resource_id', null, 'page', 1, 'revision', v, 'saved', now()) order by v)
    from texts t join s on s.n = t.n % 5, me, generate_series(1, 10) v where t.n < 50 group by me.id, s.id, t.n;
create temp table h on commit drop as select gen_random_uuid() id, r.id r, subject from r;
insert into conversations (id, user_id, subject_id, resource_id) select h.id, me.id, subject, r from h, me;
insert into messages (id, conversation_id, role, content)
    select gen_random_uuid(), h.id, case when t.n % 2 = 0 then 'user' else 'assistant' end, body
    from h, texts t where t.n < 40;
insert into usage_events (id, user_id, provider, model, input_tokens, created_at)
    select gen_random_uuid(), me.id, 'demo', 'demo', 3000, now() - i * interval '5 hours'
    from me, generate_series(1, 500) i;
drop table me, s, r, k, c, q, w, h;
"""


async def student(
    base: str,
    n: int,
    duration: float | None,
    times: dict[str, list[float]],
    bad: list[str],
    gate: tuple[asyncio.Event, list[int], list[float]] | None = None,
) -> None:
    """Opens screens until the time is over, or each one 5 times when there is no time."""
    async with httpx.AsyncClient(base_url=base, timeout=60) as c:
        (await c.post("auth/dev", json={"email": email(n)})).raise_for_status()
        ids = {}
        for key, path in {"r": "resources", "q": "quizzes", "n": "notes"}.items():
            ids[key] = [x["id"] for x in (await c.get(path)).json()]
        ids["c"] = [x["id"] for x in (await c.get("learning/mastery")).json()["concepts"]]

        async def get(path: str) -> None:
            started = time.perf_counter()
            try:
                r = await c.get(path.format(**{k: random.choice(v) for k, v in ids.items()}))  # noqa: S311
            except httpx.RequestError as e:
                times[path].append((time.perf_counter() - started) * 1000)
                bad.append(f"{type(e).__name__} {path}")
                return
            times[path].append((time.perf_counter() - started) * 1000)
            if r.status_code != 200:
                bad.append(f"{r.status_code} {path}")

        if duration is None:
            for path in sorted({p for paths in SCREENS.values() for p in paths}):
                for _ in range(5):
                    await get(path)
            return
        if gate is not None:
            ready, remaining, deadline = gate
            remaining[0] -= 1
            if remaining[0] == 0:
                deadline[0] = time.monotonic() + duration
                ready.set()
            await ready.wait()
            until = deadline[0]
        else:
            until = time.monotonic() + duration
        await asyncio.sleep(random.uniform(0, 2))  # noqa: S311
        while time.monotonic() < until:
            await asyncio.gather(*(get(p) for p in random.choice(list(SCREENS.values()))))  # noqa: S311
            await asyncio.sleep(random.uniform(1, 3))  # noqa: S311


def p95(values: list[float]) -> float:
    return statistics.quantiles(values, n=20, method="inclusive")[-1] if len(values) > 1 else values[0]


async def measure(base: str, students: int, seconds: int) -> bool:
    alone: dict[str, list[float]] = defaultdict(list)
    busy: dict[str, list[float]] = defaultdict(list)
    first: dict[str, list[float]] = defaultdict(list)
    bad: list[str] = []

    async def phase(duration: float, times: dict[str, list[float]]) -> None:
        if not students:
            return
        gate = (asyncio.Event(), [students], [0.0])
        await asyncio.gather(*(student(base, n, duration, times, bad, gate) for n in range(students)))

    await student(base, 0, None, alone, bad)
    # Everybody signs in at once while the API opens its connections, which a running server does not see.
    await phase(WARM_UP, first)
    await phase(seconds, busy)
    print(f"{'p95 ms':>8} {'median':>7} {'alone':>6} {'count':>6}")
    for path, values in sorted(busy.items(), key=lambda x: -p95(x[1])):
        typical = f"{statistics.median(alone[path]):6.0f}" if alone[path] else f"{'n/a':>6}"
        print(f"{p95(values):8.0f} {statistics.median(values):7.0f} {typical} {len(values):6}  {path}")
    every = [x for values in busy.values() for x in values]
    if every:
        print(f"{p95(every):8.0f} {statistics.median(every):7.0f} {'':6} {len(every):6}  all reads, target {TARGET_MS}")
    else:
        print(f"{'n/a':>8} {'n/a':>7} {'':6} {0:6}  all reads, no samples collected")
    start = [x for values in first.values() for x in values]
    if start:
        print(
            f"{p95(start):8.0f} {statistics.median(start):7.0f} {'':6} {len(start):6}"
            f"  first {WARM_UP} s, not counted above"
        )
    else:
        print(f"{'n/a':>8} {'n/a':>7} {'':6} {0:6}  first {WARM_UP} s, no samples collected")
    print(f"{len(bad)} failed {sorted(set(bad))}")
    return not bad and bool(every) and bool(start) and p95(every) < TARGET_MS


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--students", type=int, default=20)
    parser.add_argument("--seconds", type=int, default=30)
    args = parser.parse_args()
    admin, name = database()
    base = admin.rpartition("/")[0]
    for key in [k for k in os.environ if k.startswith("MARGINOWL_")]:
        del os.environ[key]
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = str(s.getsockname()[1])
    os.environ |= {
        "MARGINOWL_DATABASE_URL": f"{base}/{name}".replace("postgresql://", "postgresql+psycopg://", 1),
        "MARGINOWL_DEV_AUTH_SECRET": "x" * 40,
        "MARGINOWL_REQUESTS_PER_MINUTE": "100000",
    }
    with psycopg.connect(admin, autocommit=True) as conn:
        conn.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    api = None
    try:
        subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], check=True, capture_output=True)  # noqa: S603
        started = time.perf_counter()
        seed(f"{base}/{name}", args.students)
        print(f"Data for {args.students} students made in {time.perf_counter() - started:.0f} s")
        serve = ["uvicorn", "app.main:app", "--port", port, "--log-level", "warning"]
        api = subprocess.Popen([sys.executable, "-m", *serve])  # noqa: S603
        url = f"http://127.0.0.1:{port}/api/v1/"
        for _ in range(150):
            try:
                httpx.get(url + "config")
                break
            except httpx.ConnectError:
                time.sleep(0.2)
        sys.exit(0 if asyncio.run(measure(url, args.students, args.seconds)) else 1)
    finally:
        if api:
            api.kill()
            api.wait()
        with psycopg.connect(admin, autocommit=True) as conn:
            conn.execute(sql.SQL("drop database {} with (force)").format(sql.Identifier(name)))


if __name__ == "__main__":
    main()
