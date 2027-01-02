# Architecture

```
Browser ── Next.js (apps/web) ── /api/v1 rewrite ── FastAPI (services/api)
                                                      │        │        │
                                                PostgreSQL   Redis   File storage
                                                + pgvector     │     (disk or Supabase)
                                                      └── Dramatiq worker ── Qdrant (optional, off by default)
```

The browser only talks to the web origin. Next.js forwards `/api/v1`, so the session stays in HTTP-only cookies and there is no CORS setup.

## Main flows

**Upload.** The API checks the file, stores it, inserts a `queued` resource and sends a job. The worker reads each document in a process of its own, and at most two at a time for one student; the others stay `queued` until one is done. It extracts text page by page, detects headings, splits chunks and marks the resource `ready`, `partial` or `failed`. The web app polls while anything is unfinished. Unfinished work is requeued on start.

**Ask.** See [AI_PIPELINE.md](AI_PIPELINE.md). The answer streams as server-sent events: `start`, `delta`, then `done` or `error`.

**Marks.** The API and the browser extract text with different libraries, so spaces and punctuation differ. A highlight is stored as its quote and the number of letters and digits before it. The browser marks that spot only if the quote is really there (`apps/web/lib/highlight.ts`).

**Review.** The browser creates an `operation_id` when it shows a card and reuses it on retry. A unique constraint makes a repeated save return the first result.

## Decisions that differ from the specification

| Decision | Reason | Revisit when |
|---|---|---|
| Files are served by the API after an ownership check, not by signed URLs | One access rule, and no link that works for anyone holding it | Download traffic loads the API |
| Upload is one request, not initiate and complete | Files are at most 25 MB | Larger files or resumable uploads |
| Local development uses embedded PostgreSQL and a Redis-compatible server | The development machine has no Docker | Never required; `compose.yaml` is there |
| No Zustand, React Hook Form, Zod, shadcn, Motion, Tiptap, React Flow, Recharts or Dexie yet | Nothing built so far needs them | The feature that needs one starts |
| TypeScript 5.9 | The client generator and ESLint do not support 7 | They do |

**Pictures of cards** are in PostgreSQL and not in file storage. They are small, and deleting a subject or account then needs no extra step that could fail half way.

**Search by meaning.** `app/retrieval.py` asks `app/vectors.py` for the closest passages. PostgreSQL answers, or checks what Qdrant suggests. See [DATABASE.md](DATABASE.md).

The API address used by the rewrite is fixed when the web app is built (`MARGINOWL_API_URL`).
