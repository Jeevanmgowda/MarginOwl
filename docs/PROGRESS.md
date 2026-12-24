# Progress

Last updated: 24 December 2026

## State

The core journey works on a local machine: sign in, create a subject, upload a PDF, read it, ask about a topic, open the citation, save a flashcard, review it and see the review counted.

Phase 1 now also has onboarding with a sample subject, highlights, bookmarks, search inside a document, settings, password reset, data export, account deletion, and an evaluation set for search.

Phase 2 has started: decks, nine card types, AI card suggestions that wait for approval, multiple-choice quizzes that the server grades, and concept estimates on Progress that show every answer behind them.

## Checks run on Windows 11, all passing

- API: 111 tests, ruff, mypy. Search results are in [evals/README.md](../services/api/evals/README.md)
- Web: 13 unit tests, ESLint, type check, production build
- Browser: 24 tests in Edge with the demo AI provider. They include the whole journey at 1280 and 375 pixels wide, marks and search, selecting with a real mouse, suggesting, approving and reviewing cards by deck, making, taking and retaking a quiz, concept evidence and estimates, onboarding, export, deletion, password reset screens with a simulated sign-in service, and accessibility and layout checks in both themes
- `pnpm dev` with no AI provider, before Phase 2: welcome, sample subject, question, source, search inside the document
- Migration 0003 down and up on a test database that held 41 cards and 23 reviews. All were kept
- Migration 0004 down and up on the test database. All 61 cards, 33 reviews and 78 usage records were kept, and the models match the migrations
- When the processor ran far below its normal speed, the browser tests ran out of time with four at once. That is the likely cause, not a proven one. All 24 passed two at a time with a longer limit, and the four quiz and concept tests passed again later with the normal settings
- Migration 0005 up, down and up on the test database. All 97 cards, 9 quizzes and 69 answers were kept, and older questions were linked to their concepts
- Requests after about 5 idle seconds no longer fail. The API closed quiet connections just as the web server reused them. The failure was reproduced, and is gone with the longer keep-alive
- A reply that takes 40 seconds gets through the web app. Before, the web server gave up after 30

CI on GitHub (Linux) passed for the commit that added decks and suggestions. It has not been checked for quizzes or concepts. The sample PDF freshness test compares extracted page text because compressed PDF bytes vary across platforms.

## Not checked

- A real AI answer. The Anthropic and OpenAI adapters were tested against a local imitation only, so the quality of answers, suggested cards and quiz questions is unknown. A wrong answer key would mark a right answer as wrong.
- Whether a real model reuses concept names. If it does not, one idea splits into several concepts with little evidence each.
- Whether "Make a quiz on this" finds passages when a real model words a concept differently from the document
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
4. Continue Phase 2 in [ROADMAP.md](ROADMAP.md) with misconceptions. Concepts, their evidence and later checks are in `services/api/app/mastery.py`.

Known fault: Edge ignores some mouse drags that start on PDF text, about 1 start point in 10 on the test page. Dragging again from a slightly different point works. The cause is how PDF.js stretches text to fit, not MarginOwl code.

`shortcut:` comments in the code mark known limits.
