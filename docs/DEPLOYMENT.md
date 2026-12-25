# Deployment

Nothing is deployed. These steps have not been tried.

You need a host for Next.js, one for Python that runs two processes, PostgreSQL with pgvector, Redis, and Supabase for sign-in and files.

1. In Supabase, create a **private** bucket named `resources`.
2. Still in Supabase, set the Site URL to the web address. In the password recovery email template, point the link to `{{ .SiteURL }}/reset?token_hash={{ .TokenHash }}`. Reset links do not work with the default template.
3. Set the variables in `.env.example`, with `MARGINOWL_ENV=production`, `MARGINOWL_AUTH_MODE=supabase` and `MARGINOWL_STORAGE_BACKEND=supabase`. The service role key is also needed to delete accounts.
4. From `services/api`:

```sh
uv sync --locked --no-dev
uv run alembic upgrade head
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --timeout-keep-alive 75
uv run dramatiq app.worker --processes 1 --threads 2
```

5. Build the web app with `MARGINOWL_API_URL` set to the API's address. It is fixed at build time.
6. Check that the web host does not buffer server-sent events, or answers will arrive all at once. Its request size limit must allow 25 MB uploads. It must also wait at least 200 seconds for a reply, because suggested cards arrive all at once.
7. Check the connection limit of the database. Each API process can open up to 30 connections, and the worker opens some of its own. If the host allows fewer, lower `MAX_SESSIONS` in `services/api/app/db.py`, but not below 5.
8. Build the extension with `WXT_MARGINOWL_URL` set to the web address. If the Chrome Web Store gives it another id, add that id to `MARGINOWL_EXTENSION_IDS`.

`/health` reports whether the API is up. Work through the list in [SECURITY.md](SECURITY.md) before inviting students.
