# Progress

Last updated: 27 December 2026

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
- Whether the times and weights of the study plan suit real students. The weights are from the specification. Times are rough guesses until the student has done enough reviews and quizzes, and always for reading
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
3. Consider moving the folder out of OneDrive. Syncing build output slows the machine and the tests.
4. Try offline reading and review on a physical phone. Validate the [Phase 4](ROADMAP.md) tutor and exam outputs against real lecture material before relying on them. Phase 5 covers OCR, voice and past-paper analysis. The extension is in `apps/extension`, and its sign-in in `services/api/app/extension.py`. Offline storage is in `apps/web/lib/offline.ts` and the service worker in `apps/web/public/sw.js`.

Known fault: Edge ignores some mouse drags that start on PDF text, about 1 start point in 10 on the test page. Dragging again from a slightly different point works. The cause is how PDF.js stretches text to fit, not MarginOwl code.

`shortcut:` comments in the code mark known limits.
