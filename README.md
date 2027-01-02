# MarginOwl

Understand anything. Remember what matters.

Upload your lecture PDFs, Word files, slides or photos of pages, ask about any topic without finding the page first, check the page an answer came from, and keep what matters with spaced-repetition flashcards.

## Run it

You need Node 22–24 (with Corepack) and [uv](https://docs.astral.sh/uv/). Docker is not required.

```sh
corepack pnpm install
corepack pnpm dev
```

Open http://localhost:3000 and sign in with any email. The first start takes longer while Python packages install. Data is kept in `~/.marginowl`.

To study offline, run the production app with the commands below. While online, open your plan and use the download button beside each PDF you want to keep. Disconnect and open the app to review cards, practise them again, read saved documents, change bookmarks or view the saved plan. Reconnect before signing out to sync your changes.

```sh
corepack pnpm build
corepack pnpm start
```

## Scans and photos

Recognising text on scanned pages and photos needs [Tesseract](https://tesseract-ocr.github.io/tessdoc/Installation.html) on the computer that runs the worker. On Windows, `winget install UB-Mannheim.TesseractOCR` installs it, and MarginOwl finds it after a restart. For Kannada or Hindi, add the `kan` or `hin` language data. Without Tesseract everything else works, and "Add photos" is not shown.

## Study tools

Open **Study tools** from Today or the desktop sidebar. Create Markdown notes with linked pages and revision history, search your work, view your recall forecast, or schedule emergency revision. Open Smart notes online before reading the saved copies offline. Knowledge Map is also available from Progress.

With a configured provider you can teach a concept in your own words, request a practice exam, compare source explanations, or ask for a prerequisite suggestion. Choose English, Kannada or Hindi for guided feedback. Confirm a suggested prerequisite before it affects your map or plan. Practice exams are also listed under Quizzes for resuming and reviewing.

**Past papers** shows which topics earlier exams asked about. **Weekly replay** looks back at a week. **Focus session** opens one document with a timer, and **Formula workspace** draws a derivation as you write it.

## Cards from pictures and from Anki

Under Flashcards, choose **Picture cards** to cover parts of a diagram, or **Import** for a CSV file or an Anki package. In Anki, choose Export, the `.apkg` format, and leave out media. Review dates are not taken over.

## Usage page

To see what AI costs, pause it, or block it for one student, set `MARGINOWL_ADMIN_IDS` in `.env` to the `id` shown at http://localhost:3000/api/v1/me while you are signed in, and restart. "Usage of everyone" then appears in the account menu.

## Browser extension

It explains selected text, finds matching passages in your documents and sends PDFs to your library. It needs Chrome 116 or newer, or Edge.

```sh
corepack pnpm build
```

1. Open `chrome://extensions` and turn on Developer mode.
2. Choose "Load unpacked" and pick the folder `apps/extension/dist/chrome-mv3`.
3. With MarginOwl running, select text on a page, right-click it and choose "Explain with MarginOwl". The first time, choose Connect.
4. In the panel, search your documents for the selection or save it as a flashcard or passage. Open the subject in your library to turn a saved passage into a card later.
5. To send a PDF, open it and click the MarginOwl toolbar button, or right-click a same-site PDF link and choose “Send PDF to MarginOwl”. Choose a subject and press Send.

Existing connections also gain document search when the server is upgraded. Disconnect browsers you no longer use in Settings.

It talks to `http://localhost:3000`. For another address, set `WXT_MARGINOWL_URL` when you build.

## Turning explanations on

Without an AI provider, Owl shows the passages that match a question but does not write explanations. To turn explanations on, copy `.env.example` to `.env` and set:

```sh
MARGINOWL_AI_PROVIDER=anthropic
MARGINOWL_AI_API_KEY=your-key
```

## Check it

```sh
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
corepack pnpm e2e
```

Stop `pnpm dev` before `pnpm e2e`, which starts its own stack on the same ports. API checks run from `services/api`: `uv run ruff check .`, `uv run mypy app`, `uv run pytest`.

## Where things are

| Path | What it holds |
|---|---|
| `apps/web` | Next.js app |
| `apps/extension` | Browser extension, built with WXT |
| `services/api` | FastAPI app, background worker, migrations |
| `packages/api-client` | TypeScript client generated from the API |
| `packages/design-tokens` | Colours, radius and shadow for both themes |
| `design-system/marginowl` | Design rules |
| `docs` | Product, architecture, security, testing, roadmap, current state |

Start with [docs/PROGRESS.md](docs/PROGRESS.md).
