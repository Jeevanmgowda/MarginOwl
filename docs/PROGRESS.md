# Progress

Last updated: 23 December 2026

## State

The core journey works on a local machine: sign in, create a subject, upload a PDF, read it, ask about a topic, open the citation, save a flashcard, review it and see the review counted.

Phase 1 now also has onboarding with a sample subject, highlights, bookmarks, search inside a document, settings, password reset, data export, account deletion, and an evaluation set for search.

Phase 2 has started: decks, nine card types, and AI card suggestions that wait for approval.

## Checks run on Windows 11, all passing

- API: 89 tests, ruff, mypy. Search results are in [evals/README.md](../services/api/evals/README.md)
- Web: 13 unit tests, ESLint, type check, production build
- Browser: 20 tests in Edge with the demo AI provider. They include the whole journey at 1280 and 375 pixels wide, marks and search, selecting with a real mouse, suggesting, approving and reviewing cards by deck, onboarding, export, deletion, password reset screens with a simulated sign-in service, and accessibility and layout checks in both themes
- `pnpm dev` with no AI provider, before Phase 2: welcome, sample subject, question, source, search inside the document
- Migration 0003 down and up on a test database that held 41 cards and 23 reviews. All were kept
- A reply that takes 40 seconds gets through the web app. Before, the web server gave up after 30

The API checks also passed locally on Linux with the locked dependencies and PostgreSQL: 65 tests passed, 1 skipped; Ruff and mypy passed. The sample PDF freshness test compares extracted page text because compressed PDF bytes vary across platforms.

## Not checked

- A real AI answer. The Anthropic and OpenAI adapters were tested against a local imitation only, so the quality of answers and suggested cards is unknown.
- Real textbooks. The tests use a simple generated PDF and one two-column PDF printed by a browser. Images, unusual fonts, equations and scans have not been tried.
- Supabase sign-in, storage, session renewal, password reset and account deletion against a real project
- The evaluation questions. An AI wrote them and no person has reviewed them.
- Data kept after an abrupt stop. It worked before the latest features and was not repeated
- Highlights on complex PDFs, such as rotated text and equations
- Real Redis, `compose.yaml` and the updated CI workflow (not yet run)
- Semantic search with real embeddings
- Safari, Firefox, screen readers and physical phones
- Deployment

## Continue here

1. Set `MARGINOWL_AI_PROVIDER` and a key, then try three real lecture PDFs with topics whose pages you know.
2. Put those questions in a folder and measure search on them, as described in [evals/README.md](../services/api/evals/README.md). Then decide whether to turn on embeddings or tune `services/api/app/retrieval.py`.
3. Consider moving the folder out of OneDrive. Syncing build output slows the machine and the tests.
4. Continue Phase 2 in [ROADMAP.md](ROADMAP.md) with quizzes and grading.

Known fault: Edge ignores some mouse drags that start on PDF text, about 1 start point in 10 on the test page. Dragging again from a slightly different point works. The cause is how PDF.js stretches text to fit, not MarginOwl code.

`shortcut:` comments in the code mark known limits.
