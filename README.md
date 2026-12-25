# MarginOwl

Understand anything. Remember what matters.

Upload your lecture PDFs, ask about any topic without finding the page first, check the page an answer came from, and keep what matters with spaced-repetition flashcards.

## Run it

You need Node 22–24 (with Corepack) and [uv](https://docs.astral.sh/uv/). Docker is not required.

```sh
corepack pnpm install
corepack pnpm dev
```

Open http://localhost:3000 and sign in with any email. The first start takes longer while Python packages install. Data is kept in `~/.marginowl`.

To try reviewing flashcards offline, run the finished app instead of the development one, open it once and then disconnect:

```sh
corepack pnpm build
corepack pnpm start
```

## Browser extension

It explains text you select on any page, saves it as a flashcard, and sends PDFs to your library. It needs Chrome 116 or newer, or Edge.

```sh
corepack pnpm build
```

1. Open `chrome://extensions` and turn on Developer mode.
2. Choose "Load unpacked" and pick the folder `apps/extension/dist/chrome-mv3`.
3. With MarginOwl running, select text on a page, right-click it and choose "Explain with MarginOwl". The first time, choose Connect.
4. To send a PDF, open it and click the MarginOwl button in the toolbar to open the panel, then choose a subject and press Send.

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
