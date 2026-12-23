# Database

PostgreSQL 16 with pgvector. Models are in `services/api/app/models.py`. Migrations use Alembic.

| Table | Holds |
|---|---|
| `profiles` | One row per student, with the auth provider's user id, preferences and when onboarding ended |
| `subjects` | Name and exam date |
| `resources` | File details, processing status, reading position |
| `resource_pages` | Extracted text and warnings per page |
| `resource_chunks` | Search text, heading, chapter, page, optional 1536-dimension embedding |
| `highlights` | Page, quote, and how many letters and digits come before it on the page |
| `bookmarks` | One row per document and page |
| `conversations`, `messages` | Questions and answers, with the evidence label |
| `message_citations` | A copy of the evidence, so sources stay visible after a document is deleted |
| `cards` | Front, back, source, FSRS state, due time |
| `review_events` | Append-only reviews with the state before and after |
| `usage_events` | Tokens per AI answer, for limits |

- Everything belongs to a student and is deleted with them.
- Deleting a document keeps the cards made from it. Deleting a subject deletes its documents, cards and reviews.
- Row-level security is on with no policies, so Supabase's public API can read nothing. The API's own database role must own the tables.
- The same file cannot be uploaded twice by one student.

Create a migration from `services/api`, then read it before using it:

```sh
uv run alembic revision --autogenerate -m "describe the change"
```
