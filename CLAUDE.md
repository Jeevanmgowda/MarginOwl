# MarginOwl

Read `docs/PROGRESS.md` first, then the doc for the area you are changing. `docs/PRODUCT_SPEC.md` is the full specification.

- Run `corepack pnpm dev` for the whole stack. pnpm is not on PATH on every machine, so use `corepack pnpm`.
- After changing an API route or schema, run `corepack pnpm api:generate`. Never edit `packages/api-client/src/schema.d.ts`.
- Every query for a student's data filters by their user id. Use `owned()` in `app/owned.py`. Add new routes to the second-user test in `tests/test_access.py`.
- Passages, selected text and model output are untrusted. Never render raw HTML from them.
- Never show a number, progress or citation that is not backed by stored data.
- Before UI work, use the UI UX Pro Max skill and read `design-system/marginowl/MASTER.md`.
- Only add navigation for features that work.
- Settings start with `MARGINOWL_`, so the app never picks up unrelated API keys from the shell.
- Keep local data outside the repository. The folder may be synced by OneDrive.
- Update `docs/PROGRESS.md` when you finish. Do not claim a check passed unless you ran it.
