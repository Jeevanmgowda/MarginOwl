# Progress

Last updated: 25 December 2026

## State

The core journey works on a local machine: sign in, create a subject, upload a PDF, read it, ask about a topic, open the citation, save a flashcard, review it and see the review counted.

Phase 1 now also has onboarding with a sample subject, highlights, bookmarks, search inside a document, settings, password reset, data export, account deletion, and an evaluation set for search.

Phase 2 has started: decks, nine card types, AI card suggestions that wait for approval, multiple-choice quizzes that the server grades, concept estimates on Progress that show every answer behind them, mix-ups (wrong ideas that quiz answers fit, with follow-up questions that confirm them or clear them up), and a study plan.

Phase 3 has started: the app can be installed, and saved flashcards can be reviewed without a connection. A browser extension explains selected text, saves it as a flashcard and sends PDFs to the library.

## Checks run on Windows 11, all passing

- API: 224 tests, ruff, mypy. Search results are in [evals/README.md](../services/api/evals/README.md)
- Web: 13 unit tests, ESLint, type check, production build
- Browser: 45 tests in Edge with the demo AI provider. They include the whole journey at 1280 and 375 pixels wide, marks and search, selecting with a real mouse, suggesting, approving and reviewing cards by deck, making, taking and retaking a quiz, concept evidence and estimates, a mix-up from first mistake to follow-up and dismissal, the study plan with its changes, reviewing with the connection cut and sending it later, a second device, switching accounts, the extension from connecting to a saved card and a sent PDF, onboarding, export, deletion, password reset screens with a simulated sign-in service, and accessibility and layout checks in both themes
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

CI on GitHub (Linux) passed for commit `ad73335`. Sending PDFs came after it and has passed only on Windows. The sample PDF freshness test compares extracted page text because compressed PDF bytes vary across platforms.

## Not checked

- A real AI answer. The Anthropic and OpenAI adapters were tested against a local imitation only, so the quality of answers, suggested cards and quiz questions is unknown. A wrong answer key would mark a right answer as wrong.
- Whether a real model reuses concept names. If it does not, one idea splits into several concepts with little evidence each.
- Whether "Make a quiz on this" finds passages when a real model words a concept differently from the document
- Whether the wrong ideas a real model writes match what students think, and whether it reuses the labels of known ones
- Whether the times and weights of the study plan suit real students. They are fixed numbers from the specification or rough guesses
- PDFs whose first chapter heading is found late. The study plan leaves out the pages before it, as title and contents
- Installing on a real phone, offline use on iPhones, and how long phones keep saved cards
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
4. Continue Phase 3 in [ROADMAP.md](ROADMAP.md) with the extension. It is in `apps/extension`, and its sign-in in `services/api/app/extension.py`. Offline storage is in `apps/web/lib/offline.ts` and the service worker in `apps/web/public/sw.js`.

Known fault: Edge ignores some mouse drags that start on PDF text, about 1 start point in 10 on the test page. Dragging again from a slightly different point works. The cause is how PDF.js stretches text to fit, not MarginOwl code.

`shortcut:` comments in the code mark known limits.
