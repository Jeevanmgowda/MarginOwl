# Deployment

Nothing is deployed. These steps have not been tried.

You need a host for Next.js, one for Python that runs two processes, PostgreSQL with pgvector, Redis, and Supabase for sign-in and files.

1. In Supabase, create a **private** bucket named `resources`.
2. Set the variables in `.env.example`, with `MARGINOWL_ENV=production`, `MARGINOWL_AUTH_MODE=supabase` and `MARGINOWL_STORAGE_BACKEND=supabase`.
3. From `services/api`:

```sh
uv sync --locked --no-dev
uv run alembic upgrade head
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000
uv run dramatiq app.worker --processes 1 --threads 2
```

4. Build the web app with `MARGINOWL_API_URL` set to the API's address. It is fixed at build time.
5. Check that the web host does not buffer server-sent events, or answers will arrive all at once. Its request size limit must allow 25 MB uploads.

`/health` reports whether the API is up. Work through the list in [SECURITY.md](SECURITY.md) before inviting students.
