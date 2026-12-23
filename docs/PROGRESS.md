# Progress

Last updated: 23 December 2026

## State

The core journey works on a local machine: sign in, create a subject, upload a PDF, read it, ask about a topic, open the citation, save a flashcard, review it and see the review counted.

## Checks run on Windows 11, all passing

- API: 50 tests, ruff, mypy
- Web: 9 unit tests, ESLint, type check, production build
- Browser: 12 tests in Edge with the demo AI provider. They include the whole journey at 1280 and 375 pixels wide, and accessibility and layout checks in both themes
- `pnpm dev` with no AI provider, checked in a browser
- Data still present after the stack was stopped abruptly and restarted

## Not checked

- A real AI answer. The Anthropic and OpenAI adapters were tested against a local imitation only, so answer quality is unknown.
- Real textbooks. The tests use a simple generated PDF and one two-column PDF printed by a browser. Images, unusual fonts, equations and scans have not been tried.
- Supabase sign-in, storage and session renewal against a real project
- Real Redis, `compose.yaml` and the CI workflow
- Semantic search with real embeddings
- Safari, Firefox, screen readers and physical phones
- Deployment

## Continue here

1. Set `MARGINOWL_AI_PROVIDER` and a key, then try three real lecture PDFs with topics whose pages you know.
2. Turn those questions into an evaluation set and tune the thresholds in `services/api/app/retrieval.py`.
3. Consider moving the folder out of OneDrive. Syncing build output slows the machine and the tests.
4. Build the remaining Phase 1 items in [ROADMAP.md](ROADMAP.md).

`shortcut:` comments in the code mark known limits.
