# Progress

Last updated: 2 January 2027

## UI brief refresh, 2 January 2027

Updated the [UI master prompt](CLAUDE_UI_MASTER_PROMPT.md) for batched cards, deferred loading, slow-phone checks, accessible navigation and language, session revocation and upload recovery. Rechecked the route, component, extension and reference inventories. This was a documentation change. Keyboard passage selection, real screen-reader validation and slow-phone performance remain implementation or testing work.

## Speed, security and accessibility, 2 January 2027

**Speed.** The targets of the specification are measured; the numbers are in [TESTING.md](TESTING.md). The API keeps the database connections it opened, the slowest reads load only the columns they need, the flashcard page shows 100 cards at a time, and Today and Study tools no longer load the formula library. `services/api/evals/load_bench.py` repeats the API part.

**Security.** All routes, sign-in, uploads, imports, the worker, the extension and the web policy were read, and large uploads were tried against a server of its own. Four things are fixed: anybody could send files of any size without signing in; signing out left the session open at Supabase; a new password left connected extensions open; and the API documentation loaded scripts from another site in production. Browsers are also told to use https only. [SECURITY.md](SECURITY.md) lists what is left.

**Accessibility.** The findings and what is still open are in [TESTING.md](TESTING.md).

**Uploads.** Loading the libraries of the reading process took 5 to 20 seconds when the computer was busy, and only then was a document read in half a second. The worker now keeps one loaded process waiting, so a single PDF is ready in about a second. Several at once still wait for new processes: six took 41 seconds on a computer that was short of memory.

Checked on Windows: 494 API tests passed with 36 skipped, and after the last changes the account, access and worker tests again; ruff, mypy for Windows and Linux, lint, type checks, 16 web tests and the production build. In the last full browser run 77 of 78 tests passed. A Word file and slides were not ready within 30 seconds while the computer was short of memory; that test then passed three times out of three. The document, journey and account tests passed again on the final code.

CI failed for `b76fd5c` because the API client was not generated again after a change of a description, and because mypy on Linux does not know a Windows constant in the worker. Both are fixed.

## Full redesign brief, 2 January 2027

Updated [the Claude Code UI master prompt](CLAUDE_UI_MASTER_PROMPT.md) with sign-in, signup, password recovery, reset states, a one-time owl animation and the UI UX Pro Max workflow. Verified the brief against 23 page routes, 41 shared web TSX files, five extension TSX files and 21 unique design references. This edit changes documentation only. The proposed redesign and logo animation have not been implemented or browser-tested in this pass.

## Safer document reading, 2 January 2027

The worker (`app/worker.py`) now reads each document in a process of its own and stops it after 10 minutes. A file that crashes or hangs it fails alone, with a message. One student has at most two documents read at a time (`MARGINOWL_CONCURRENT_DOCUMENTS`); the others stay "Waiting to be read" and start when one is done. The worker has four threads instead of two, so one student cannot take all of them. This is not a sandbox: see [SECURITY.md](SECURITY.md).

Starting the process takes about 3 seconds on the development computer, and longer when it is busy. That is why one now waits ready; see above. The AI libraries are only loaded when they are used, which halved it.

Checked on Windows: 486 API tests passed with 36 skipped (35 need a Qdrant server, one needs Linux), and after two small later fixes the worker, document, upload and vector tests again; ruff and mypy. In the full browser run 75 of 76 tests passed. One review test ran out of time while other tests kept the computer busy, and then passed three times out of three. The document and journey tests passed again with the final code. Eight PDFs uploaded at once to the real worker were never read more than two at a time, and all were ready after 12 seconds.

CI failed for `cf50e3e` because the made-up Anki file of a test had no column for the note type, which the import now reads. The test is fixed.

Not checked: the memory limit together with real documents, because it only works on Linux.

## Study interface update, 2 January 2027

Grouped and filtered 12 study destinations. Updated the formula editor and preview, focus setup, past paper picker, weekly comparison and week navigation, voice controls, import guidance and admin usage layout. Updated the study design notes and Claude UI prompt.

Web lint and 15 unit tests passed. The production build including TypeScript passed with temporary local font substitutions. Chrome with synthetic responses checked Study tools, formulas, focus setup, past papers, weekly replay and admin at 320, 768 and 1280px without page overflow. Axe reported no violations for the selected WCAG A/AA rules at 320px dark and 1280px light. Filtering and fraction insertion worked. Production fonts, the full browser suite and live integrations were not verified in this pass.

## The rest of the roadmap, 2 January 2027

The features that were left on the roadmap are built. [ROADMAP.md](ROADMAP.md) ends with what is still open.

| New | Where |
|---|---|
| Picture cards from a file or a page, also offline | `app/card_images.py`, `components/picture-dialog.tsx`, migration 0018 |
| Anki packages, old and new format | `app/anki.py` |
| Past papers, and exams with both kinds of questions | `app/papers.py`, `app/quizzes.py`, migration 0019 |
| Measured reading time, used by the study plan, and the weekly replay | `lib/use-reading-time.ts`, `app/replay.py`, migration 0020 |
| Dictation, reading aloud, focus sessions, reminders, formula workspace | `components/voice.tsx`, `focus-timer.tsx`, `reminder.tsx`, `formula.tsx` |
| Admin page, pausing AI, token limit | `app/admin.py`, migration 0021 |
| Request limits, scripts only with a nonce, memory limit of the worker, files without a document, weekly audit | `app/limits.py`, `apps/web/proxy.ts`, `app/worker.py`, `app/orphans.py`, `.github/workflows/audit.yml` |

Checked on Windows: 482 API tests with 36 skipped (35 need a Qdrant server, one needs Linux), ruff, mypy, lint, type checks, 15 unit tests and the production build. In the last full browser run 75 of 76 tests passed. The admin page test failed, because its list stops at 100 students. A search by email was added, and that test passed afterwards with the other tool and quiz tests. Migrations 0018 to 0021 went up, down and up on a database of their own without losing older rows. `pnpm dev` was opened in a browser with the new script policy: signing in, uploading and reading a PDF gave no errors. `corepack pnpm files` was tried on throwaway data. The Anki tests also pass on Python 3.13. Two packages from Anki's own library, one in each format, are the test files.

The dependency audit found two weaknesses that do not apply: one in Pillow needs ImageMath and a TIFF file, and one in KaTeX needs another weakness first.

Evidence for concepts is now chosen by question and not by quiz, so the choices of a mixed exam count and its written answers never do. A test checks both.

CI failed for `e9bdb73` because a browser test sent a made-up reply without `can_retry`. The test is fixed.

Not checked: anything with a real AI provider, such as whether it finds the questions of a real paper; real microphones, voices and notifications; Anki packages made by students; the memory limit, which only works on Linux and is off by default; listing files at a real Supabase project; and the audit workflow on GitHub.

## Interface motion, 2 January 2027

Added CSS feedback for shared button presses, dialogs, account menus, Study tools arrows and flashcard answers. Shared dialogs now restore keyboard focus after dismissal. Updated the UI prompt with timing and reduced-motion behaviour.

Changed TSX files passed lint, all 13 web unit tests passed and the production build including TypeScript passed with temporary local font substitutes. Chrome with fixture responses verified dialog and menu animations, dialog keyboard focus return, tool arrow movement and answer reveal at 320px dark and 1280px light with normal and reduced motion. The full browser suite and production fonts were not checked.

## Storage proposal, 2 January 2027

The [database implementation prompt](CLAUDE_DATABASE_MASTER_PROMPT.md) assigns storage responsibilities and proposes an optional Qdrant index with pgvector fallback. No new service is enabled and no records were migrated.

## Design brief, 2 January 2027

Added [the Claude Code UI prompt](CLAUDE_UI_MASTER_PROMPT.md) with decisions for the 21 supplied design resources, component coverage and acceptance checks. This is a brief for future implementation. No application behaviour changed in this step.

## Web interface, 2 January 2027

The shell links directly to search, distinguishes the active phone tab and keeps navigation reachable on short screens. Today separates its recommendation from shortcuts and avoids repeating the recommended reading. Library filters multiple subjects by name. Study tools includes Knowledge Map in the same list. Shared buttons, fields, notices, dialogs, ruled margins and focus styles were updated, along with review spacing and copilot selectors.

Web lint and 13 unit tests passed. The regular build could not fetch Google Fonts. A temporary local font substitution allowed the production build, including TypeScript, to pass. Chrome with fixture responses showed no horizontal overflow on Today, Library or Study tools at 320, 375, 768 and 1280 px in both themes. Axe found no WCAG 2 A/AA or 2.1 AA violations on those screens at 320 and 1280 px. Subject filtering, no matches, dialog dismissal with Escape and the search shortcut worked. Edge failed to launch. The real fonts and full browser suite remain unchecked for this update.

## An optional second search index, 2 January 2027

Search by meaning can use Qdrant beside PostgreSQL. **It is off, and nothing changes until it is turned on.** PostgreSQL stays in charge of everything. [DATABASE.md](DATABASE.md) has who owns what, turning it on, and going back. The code is in `app/vectors.py`, `app/qdrant.py` and `app/vector_index.py`. Migration 0017 adds one table and triggers, and runs with the next start.

| | Built | On by default | Checked |
|---|---|---|---|
| pgvector behind one interface | yes | yes | same results as before, all suites |
| List of index work, filled by triggers | yes | yes, it only notes changes | every way of deleting, migration down and up |
| Qdrant, shadow mode, falling back | yes | no | stand-in, and Qdrant 1.21.0 on this computer |
| `corepack pnpm index` commands | yes | no | stand-in, real server, with the app running and stopped |

Checked on Windows: 478 API tests with 16 skipped, all 66 browser tests, ruff, mypy. 19 of the index tests ran against a real Qdrant server. Cases that a healthy server cannot produce, such as forged ids, late writes and strange replies, ran only against the stand-in. The real launcher, queue and worker went through an outage: search went on, a document deleted meanwhile was gone at once, and its vectors went 46 seconds after Qdrant was back. Measurements are in [evals/README.md](../services/api/evals/README.md). They do not justify switching yet.

Not checked: the Docker service in `compose.yaml` and the Qdrant service in CI (no Docker here), a server with an API key or over https, and real embeddings. Not built: looking for files that no document belongs to. The share of searches that fall back can only be read from the log.

Also fixed: a document that was being read when the app stopped is read again after the next start.

## Documents beyond PDF, 2 January 2027

Word files, presentations and photos of pages become documents, and text on scans is recognised with Tesseract (Phase 5A). They are turned into PDFs, so the reader, citations, highlights and offline copies work with them. The code is in `services/api/app/convert.py` and `ocr.py`. There is no migration.

Checked on Windows: 421 API tests with one skipped, ruff, mypy, 13 unit tests, the production build, and all 66 browser tests. The browser run includes the change of the web interface described above.

A page turned offline is now saved at once. Before, leaving within half a second lost it, which is why CI failed for `819188f` and `ae916ab`. CI has not run since.

Not checked: real scans, photos from a phone camera, handwriting, Word files and slides made by people, and recognition in Kannada and Hindi, which needs extra language data.

## State

The core journey works on a local machine: sign in, create a subject, upload a PDF, read it, ask about a topic, open the citation, save a flashcard, review it and see the review counted.

Phase 1 now also has onboarding with a sample subject, highlights, bookmarks, search inside a document, settings, password reset, data export, account deletion, and an evaluation set for search.

Phase 2 is built: decks, nine card types with hints, CSV import, review history, a forecast and a choice of target recall, AI card suggestions that wait for approval, multiple-choice and written quizzes with a time limit and saved answers, concept estimates that show every answer behind them, concepts that can be renamed, joined and put in order, mix-ups with follow-up questions and the student's own words, and a study plan with weekly times and the student's own pace. It is not proven with a real AI provider.

Phase 3 now supports offline reading, page position and bookmarks in downloaded PDFs, a dated read-only plan, and repeated practice of saved flashcards. Each rating is sent separately after reconnection. The server calculates the next due date. A browser extension explains selected text, finds it in the student's documents, saves it as a flashcard or a passage, and sends PDFs to the library.

Phase 4 adds Study tools on Today and the desktop sidebar. Text teach-back and resource comparison support English, Kannada and Hindi. Practice exams reuse saved timed attempts with flags, question navigation, scoring, review and a recovery schedule. A two-week recall forecast, emergency revision slots, Markdown notes with revisions and backlinks, offline note reading and search are available. Migration 0016 stores notes, exam settings and flags.

Phase 4 started with Progress → Knowledge Map. Students can filter by subject, search concepts, follow prerequisite arrows or a list, write definitions and create cards from quiz sources. The map shows submitted multiple-choice evidence and student-defined links. Migration 0015 adds definitions after the existing extension consent migration.

## Checks run on Windows 11, all passing

The combined Phase 4 run passed 406 API tests with one skip, Ruff checks and formatting, mypy, web lint and type checks, 13 unit tests and the production build. All 10 targeted Edge tests passed across Study tools, Knowledge Map, quizzes and planning. They covered offline notes, exam recovery and narrow-screen accessibility. The isolated test copy matched the changed application files. Alembic reported 0016 as the head. Live AI quality, the entire browser suite and remote CI remain unchecked for these changes.

Knowledge Map checks on 27 December passed with 397 API tests and one skip, Ruff, mypy, lint, type checking, 13 unit tests, production build and three Edge tests for mastery and the map. The map test covers 1280 and 320 pixels in both themes with axe. Browser tests ran on a separate local stack with demo AI. The full browser suite and GitHub CI have not been run for this feature.

The offline suite passed all 11 tests. The final combined Edge run covered 19 tests across offline use, document search and bookmarks, planning and the extension. It passed with no failures. This includes switching accounts after downloading a PDF, syncing bookmark additions and removals, and counting two ratings of one card exactly twice. The production build, lint, type checks and 13 unit tests passed.

On 26 December the production build passed. All six Edge extension tests passed in 2.1 minutes with the updated consent screen, as did 25 API tests for the extension, saved passages and access controls. The full-suite counts below are from earlier runs. Existing connections can search for quotes after the upgrade. Students can revoke them in Settings.

- API: 396 tests, ruff, mypy. Search results are in [evals/README.md](../services/api/evals/README.md)
- Web: 13 unit tests, ESLint, type check, production build
- Browser: 53 tests in Edge with the demo AI provider. They include the whole journey at 1280 and 375 pixels wide, marks and search, selecting with a real mouse, suggesting, approving and reviewing cards by deck, making, taking and retaking a quiz, concept evidence and estimates, a mix-up from first mistake to follow-up and dismissal, timed and written quizzes, importing cards, hints and card history, renaming, joining and ordering concepts, reasons in the student's own words, the study plan with its changes, reviewing with the connection cut and sending it later, a second device, switching accounts, the extension from connecting to a saved card, a saved passage, a selection found in a document and a sent PDF, onboarding, export, deletion, password reset screens with a simulated sign-in service, and accessibility and layout checks in both themes
- Migrations 0009 to 0012 up, down and up on the test database. All cards, questions, answers and concepts were kept. Going back below 0009 deletes written quizzes, because the older version cannot hold them
- Migration 0013 up, down and up on the test database. Everything else was kept. Going back deletes saved passages
- `pnpm dev` with no AI provider, before Phase 2: welcome, sample subject, question, source, search inside the document
- Migration 0003 down and up on a test database that held 41 cards and 23 reviews. All were kept
- Migration 0004 down and up on the test database. All 61 cards, 33 reviews and 78 usage records were kept, and the models match the migrations
- Many requests at once no longer block each other. Requests waiting for a database connection took every thread, so the requests that held the connections could not finish, and pages stalled for 30 seconds or failed. 105 requests at once failed before. 210 now finish in under 6 seconds.
- Browser tests ran out of time on this machine several times before that fix. All 27 have passed twice since, with the normal settings. The cause is not proven: files that never touch the database were slow too, and the processor once ran far below its normal speed
- Migration 0008 up, down and up on the test database. All 276 cards, 148 quizzes and 724 answers were kept
- Migration 0007 up, down and up on the test database. All 130 cards, 61 quizzes, 365 answers and 194 concepts were kept
- Migration 0006 up, down and up on the test database. All 110 cards, 28 quizzes, 220 answers and 133 concepts were kept
- Migration 0005 up, down and up on the test database. All 97 cards, 9 quizzes and 69 answers were kept, and older questions were linked to their concepts
- Requests after about 5 idle seconds no longer fail. The API closed quiet connections just as the web server reused them. The failure was reproduced, and is gone with the longer keep-alive
- A reply that takes 40 seconds gets through the web app. Before, the web server gave up after 30

CI on GitHub (Linux) passed for commit `a00de51`, with all of Phase 2. Finding a selection, saved passages and sending PDFs from links came after it and have passed only on Windows. The sample PDF freshness test compares extracted page text because compressed PDF bytes vary across platforms.

## Seen once and not explained

In one browser run, a request for due flashcards never got a reply, and Today stayed on "Loading your day". Every other request at that moment took milliseconds. 2,826 requests in the same bursts afterwards, to the API and through the web server, all got a reply, and the next full run passed. Reloading the page is the way out if it happens.

## Not checked

- A real AI answer. The Anthropic and OpenAI adapters were tested against a local imitation only, so the quality of answers, suggested cards and quiz questions is unknown. A wrong answer key would mark a right answer as wrong.
- Marking written answers, and reading a student's own words, with a real model. Both ran only on the demo provider
- Whether a real model reuses concept names. If it does not, one idea splits into several concepts with little evidence each.
- Whether "Make a quiz on this" finds passages when a real model words a concept differently from the document
- Whether the wrong ideas a real model writes match what students think, and whether it reuses the labels of known ones
- Whether the times and weights of the study plan suit real students. The weights are from the specification. Times are rough guesses until the student has read, reviewed and answered enough
- PDFs whose first chapter heading is found late. The study plan leaves out the pages before it, as title and contents
- Installing on a real phone, offline use on iPhones, and how long phones keep saved cards
- The extension's right-click item on PDF links in a real menu. It is offered only for links whose address has `.pdf` in it, and works only for files on the same site as the page
- The extension's real right-click menu, shortcut and side panel, and selections in the PDF viewer of the browser. Tests start what the menu does and open the panel as a page
- Sending PDFs from real course sites. The tests use a small site with a login, a PDF inside a page, and a link that works once
- Real textbooks. The tests use a simple generated PDF and one two-column PDF printed by a browser. Images, unusual fonts, equations and scans have not been tried.
- Supabase sign-in, storage, session renewal, password reset and account deletion against a real project
- The evaluation questions. An AI wrote them and no person has reviewed them.
- Data kept after an abrupt stop. It worked before the latest features and was not repeated
- Highlights on complex PDFs, such as rotated text and equations
- Real Redis and `compose.yaml`
- The CI rule that lets each commit on `main` finish its own run
- Semantic search with real embeddings
- Safari, Firefox, screen readers and physical phones
- Deployment

## Continue here

1. Set `MARGINOWL_AI_PROVIDER` and a key, then try three real lecture PDFs with topics whose pages you know.
2. Put those questions in a folder and measure search on them, as described in [evals/README.md](../services/api/evals/README.md). Then decide whether to turn on embeddings or tune `services/api/app/retrieval.py`.
3. Read two or three real past papers and compare what is found with the papers themselves. Import a real Anki deck.
4. Consider moving the folder out of OneDrive. Syncing build output slows the machine and the tests.
5. Try offline reading and review on a physical phone. Validate the [Phase 4](ROADMAP.md) tutor and exam outputs against real lecture material before relying on them. The extension is in `apps/extension`, and its sign-in in `services/api/app/extension.py`. Offline storage is in `apps/web/lib/offline.ts` and the service worker in `apps/web/public/sw.js`.

Known fault: Edge ignores some mouse drags that start on PDF text, about 1 start point in 10 on the test page. Dragging again from a slightly different point works. The cause is how PDF.js stretches text to fit, not MarginOwl code.

`shortcut:` comments in the code mark known limits.
