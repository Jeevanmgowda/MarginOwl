# Database

## Who owns what

| Store | Holds | If it is lost |
|---|---|---|
| PostgreSQL | Everything that counts: accounts, documents and their text, vectors, notes, cards and their pictures, reviews, quizzes, plans, limits, and the list of index work | Restore a backup, together with the files |
| File storage (disk or Supabase) | The files of documents | Restore a backup, together with PostgreSQL |
| Qdrant (optional, off by default) | A copy of the vectors, with chunk, document and student ids and a number for the version | Nothing is lost. Build it again with a backfill |
| Redis | Messages that wake the worker | Nothing is lost. PostgreSQL knows what is unfinished |
| IndexedDB in the browser | Saved cards and their pictures, documents, notes and plan, and actions not sent yet | Actions not sent yet are lost. The rest is downloaded again |

Notes, quizzes and conversations stay in PostgreSQL. A second database for them would need its own rules for consistency, privacy and deletion, and would not make search faster.

## Tables

PostgreSQL 16 with pgvector. Models are in `services/api/app/models.py`. Migrations use Alembic.

| Table | Holds |
|---|---|
| `profiles` | One row per student, with the auth provider's user id, preferences, target recall and when onboarding ended |
| `subjects` | Name and exam date |
| `resources` | File details, processing status, reading position |
| `resource_pages` | Extracted text and warnings per page |
| `resource_chunks` | Search text, heading, chapter, page, optional 1536-dimension embedding |
| `index_jobs` | One row per document for the optional Qdrant index: which version PostgreSQL has, which one was copied, and when to try again. Triggers write it. It has no foreign key, because it has to outlive the document |
| `highlights` | Page, quote, and how many letters and digits come before it on the page |
| `bookmarks` | One row per document and page |
| `conversations`, `messages` | Questions and answers, with the evidence label |
| `message_citations` | A copy of the evidence, so sources stay visible after a document is deleted |
| `decks` | Named groups of cards inside a subject |
| `cards` | Type, front, back, hint, wrong choices, deck, source (a document page or a web address), FSRS state, due time. Picture cards share a picture and have all the covered boxes and the one they ask about. Multiple choice keeps its right answer in `back` |
| `card_images` | The picture of one or more cards, written anew as WebP. It is in the database and not in file storage, so that it goes with its subject or account. It goes with its last card, and counts towards the storage limit |
| `card_suggestions` | Cards written by AI that wait for approval. Adding one creates a card and deletes the suggestion |
| `saved_passages` | Text from web pages that the student kept without making a card, with the address and title of the page |
| `review_events` | Append-only reviews. Ratings, times and whether the hint was used never change. The states before and after are worked out again when an earlier review arrives late from an offline device |
| `quizzes` | Title, subject, source, kind (multiple choice, written or mixed) and time limit of each quiz |
| `quiz_questions` | Question, options in their shown order, the right one, concept, explanation, page and quote. Written questions have a good answer and its points instead of options |
| `quiz_drafts` | The answers of a quiz that is not finished, and when it was started. The time limit counts from there. Finishing deletes it |
| `quiz_attempts` | Append-only. One row per finished attempt. A repeated request finds the first one by its operation id |
| `quiz_answers` | The option chosen for each question, empty when left out, and whether it was right. Written answers have their text, the points reached and feedback. Scores are counted from these |
| `concepts` | One name per idea in a subject. Migration 0015 adds the student's definition, limited to 4,000 characters through the API. Joining preserves distinct definitions and refuses a join that would truncate them. Downgrading drops definitions. Quiz questions point to it. After renaming or joining, the old name stays as a row that points to the current concept, so a later quiz cannot bring it back. Estimates are worked out from `quiz_answers` when asked for and are not stored |
| `concept_needs` | Which concept the student wants to understand before another. There are never loops |
| `misconceptions` | A wrong idea about a concept, and when it was dismissed. Its status is worked out from `quiz_answers` and not stored |
| `quiz_traps` | Which wrong option of a question holds which wrong idea |
| `papers` | One row per past exam paper: the questions found in it, with page, marks and topic, and how many were left out |
| `reading_events` | Append-only. Seconds that a page was open while the student was active |
| `plan_topics` | What the student decided about a chapter: importance, a day it was moved to, and when it was read. The plan is worked out and not stored |
| `plan_days` | Days with other minutes than usual |
| `plan_weekdays` | Weekdays with other minutes in every week. A row in `plan_days` wins |
| `extension_sessions` | Connected browsers. A one-time code, then a token, both only as hashes, with an end date |
| `ai_controls` | One row: whether an admin paused AI for everybody, and another monthly limit. `profiles.ai_blocked` does it for one student |
| `usage_events` | Tokens for each AI answer, batch of suggested cards or quiz, and one row for each charged OCR attempt, for limits |

- Everything belongs to a student and is deleted with them.
- Deleting a document keeps the cards and quizzes made from it. Deleting a quiz deletes its results, so they stop counting towards concepts. Deleting a deck keeps its cards. Deleting a subject deletes its documents, decks, cards, saved passages, reviews and quizzes.
- Row-level security is on with no policies, so Supabase's public API can read nothing. The API's own database role must own the tables.
- The same file cannot be uploaded twice by one student.

Create a migration from `services/api`, then read it before using it:

```sh
uv run alembic revision --autogenerate -m "describe the change"
```

## Migration 0016

The notes table stores the owner, subject and an ordered JSONB array of revisions. A save locks the row and verifies the client's revision number. Restoring an old revision creates a new one on save. Backlinks use current revisions. Deleted targets are omitted when resolving links. Subject and account deletion cascade, and the account export includes revisions. The API checks ownership of linked notes and cited pages.

The quizzes table stores optional exam settings. Quiz drafts store flagged question IDs. Existing quizzes have no exam settings. The server derives marks from the submitted results. Downgrading removes notes, exam settings and flags.

## Migrations 0018 to 0021

Picture cards, mixed exams and past papers, reading time, and the AI controls. They add four tables and a few columns and change no existing row. Going back deletes what the older version cannot hold: picture cards, mixed quizzes with their results, papers, reading times and the controls.

Evidence for concepts, mix-ups and the plan is chosen by question and not by quiz since 0019: only questions with options count, also inside a mixed exam.

## Files without a document

A crash can leave a file that no document uses. To list them: `corepack pnpm files`. To delete them for good: `corepack pnpm files --yes`. Files of the last day are left alone, and it stops when the database has no documents at all. Without `pnpm dev`, run `uv run python -m app.orphans` in `services/api`.

## The optional Qdrant index

Off by default. `MARGINOWL_VECTOR_BACKEND` chooses who answers a search by meaning:

| Mode | What happens |
|---|---|
| `pgvector` (default) | PostgreSQL answers. Qdrant is not needed |
| `shadow` | PostgreSQL answers. Afterwards the same search goes to Qdrant, one at a time, and only the difference is logged |
| `qdrant` | Qdrant suggests chunk ids. PostgreSQL checks the owner, documents, chapter and model of each, and works out the similarity itself. It answers alone when Qdrant is down, slow (over a second), behind for any of the documents, or suggests an id that does not pass |

Keyword search, the merging of both lists, the evidence label and citations are the same in every mode.

**Keeping up.** Triggers on `resource_chunks` and `resources` note every change in the same transaction, cascades included. A job only says that a document changed. Whoever takes it makes Qdrant match what PostgreSQL holds at that moment, so late, repeated and disordered jobs do no harm. The worker looks for work every minute, so a copy or removal can take that long. A deleted document is removed twice, two minutes apart, so a slow writer cannot bring it back. Adding is tried 10 times, removing until it works. A document that was never copied leaves no row behind when it is deleted.

**Migration 0017** adds `index_jobs`, its triggers and a row for each document with text. It changes no other table. Downgrading removes all of it.

### Turning it on

1. Start Qdrant 1.21. With Docker: `docker compose --profile qdrant up -d`. Without Docker, start the program with `QDRANT__SERVICE__HOST=127.0.0.1` and `QDRANT__TELEMETRY_DISABLED=true`, because it listens on every network by default. On Windows, keep its storage in a short path.
2. Set `MARGINOWL_QDRANT_URL` and `MARGINOWL_VECTOR_BACKEND=shadow`, with embeddings already set up. Restart the API and the worker.
3. See what there is to do, then do it. Run it again to go on after a stop:

```sh
corepack pnpm index backfill
corepack pnpm index backfill --yes --limit 500
corepack pnpm index status
```

These work on the data of `pnpm dev`, whether it is running or not. On a server, where the settings are in the environment, run `uv run python -m app.vector_index …` in `services/api` instead.

The worker also copies what is waiting by itself. Nothing here asks an embedding provider for new vectors. Passages without a vector of the current model are counted and left out.

4. Use the app for a while. The API log has a line for each search, without any text or ids: `vector search backend=shadow outcome=compared ms=8.1 expected=20 shared=20 extra=0`. `shared` well below `expected` means that Qdrant finds something else.
5. Check both sides, and repair with `--yes`: `corepack pnpm index reconcile`.
6. Only then set `MARGINOWL_VECTOR_BACKEND=qdrant` and restart. In the log, `outcome=fallback-…` against `outcome=used` is the share of searches that PostgreSQL had to answer.

`status` shows how many documents are copied, waiting or given up, removals that failed so far, and how old the oldest waiting job is.

### Going back

Set `MARGINOWL_VECTOR_BACKEND=pgvector` and restart the API and the worker. Nothing has to be restored, because PostgreSQL kept its vectors all along. **Leave `MARGINOWL_QDRANT_URL` set**, so documents that students delete are still removed from Qdrant.

To stop using Qdrant for good, drop its collections before removing the address:

```sh
corepack pnpm index cleanup
corepack pnpm index cleanup --yes
```

After a change of the embedding model, the same command drops the collections of earlier models and spares the current one.
