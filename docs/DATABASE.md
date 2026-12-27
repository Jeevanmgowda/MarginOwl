# Database

PostgreSQL 16 with pgvector. Models are in `services/api/app/models.py`. Migrations use Alembic.

| Table | Holds |
|---|---|
| `profiles` | One row per student, with the auth provider's user id, preferences, target recall and when onboarding ended |
| `subjects` | Name and exam date |
| `resources` | File details, processing status, reading position |
| `resource_pages` | Extracted text and warnings per page |
| `resource_chunks` | Search text, heading, chapter, page, optional 1536-dimension embedding |
| `highlights` | Page, quote, and how many letters and digits come before it on the page |
| `bookmarks` | One row per document and page |
| `conversations`, `messages` | Questions and answers, with the evidence label |
| `message_citations` | A copy of the evidence, so sources stay visible after a document is deleted |
| `decks` | Named groups of cards inside a subject |
| `cards` | Type, front, back, hint, wrong choices, deck, source (a document page or a web address), FSRS state, due time. Multiple choice keeps its right answer in `back` |
| `card_suggestions` | Cards written by AI that wait for approval. Adding one creates a card and deletes the suggestion |
| `saved_passages` | Text from web pages that the student kept without making a card, with the address and title of the page |
| `review_events` | Append-only reviews. Ratings, times and whether the hint was used never change. The states before and after are worked out again when an earlier review arrives late from an offline device |
| `quizzes` | Title, subject, source, kind (multiple choice or written) and time limit of each quiz |
| `quiz_questions` | Question, options in their shown order, the right one, concept, explanation, page and quote. Written questions have a good answer and its points instead of options |
| `quiz_drafts` | The answers of a quiz that is not finished, and when it was started. The time limit counts from there. Finishing deletes it |
| `quiz_attempts` | Append-only. One row per finished attempt. A repeated request finds the first one by its operation id |
| `quiz_answers` | The option chosen for each question, empty when left out, and whether it was right. Written answers have their text, the points reached and feedback. Scores are counted from these |
| `concepts` | One name per idea in a subject. Migration 0015 adds the student's definition, limited to 4,000 characters through the API. Joining preserves distinct definitions and refuses a join that would truncate them. Downgrading drops definitions. Quiz questions point to it. After renaming or joining, the old name stays as a row that points to the current concept, so a later quiz cannot bring it back. Estimates are worked out from `quiz_answers` when asked for and are not stored |
| `concept_needs` | Which concept the student wants to understand before another. There are never loops |
| `misconceptions` | A wrong idea about a concept, and when it was dismissed. Its status is worked out from `quiz_answers` and not stored |
| `quiz_traps` | Which wrong option of a question holds which wrong idea |
| `plan_topics` | What the student decided about a chapter: importance, a day it was moved to, and when it was read. The plan is worked out and not stored |
| `plan_days` | Days with other minutes than usual |
| `plan_weekdays` | Weekdays with other minutes in every week. A row in `plan_days` wins |
| `extension_sessions` | Connected browsers. A one-time code, then a token, both only as hashes, with an end date |
| `usage_events` | Tokens for each AI answer, batch of suggested cards or quiz, for limits |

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
