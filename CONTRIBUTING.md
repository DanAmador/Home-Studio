# Contributing to HomeStudio

Thanks for helping make HomeStudio better.

## Reporting bugs

Before opening an issue, check the [Troubleshooting guide](docs/guide/troubleshooting.html) and existing issues.

When you file a bug report, include:
1. Your operating system and architecture (Windows x64 or macOS Apple Silicon) and whether you are running the packaged zip or from source.
2. What you did, what you expected, and what happened instead.
3. Diagnostics from **Settings → Copy diagnostics** (or logs as described in [Send a log](docs/guide/send-a-log.html)).

## Running from source

### Prerequisites
- **Node.js 22.19** or newer
- **pnpm 10** (`corepack enable`)
- **ffmpeg** and **ffprobe** on your `PATH`
- **git**

### Setup and common commands

```bash
git clone https://github.com/DanAmador/Home-Studio.git
cd Home-Studio
pnpm install
```

| Command | What it does |
|---|---|
| `pnpm dev` | Runs the engine on `http://127.0.0.1:4710` and the Vite UI dev server on `http://127.0.0.1:4711` |
| `pnpm start` | Builds the production UI and serves everything from the engine at `http://127.0.0.1:4710` |
| `pnpm typecheck` | Type-checks every workspace package |
| `pnpm test` | Runs unit and integration tests across all packages |
| `pnpm test:e2e` | Runs the Playwright end-to-end suite against a throwaway store |
| `pnpm package` | Builds a self-contained release zip for your current platform (or `--platform darwin-arm64\|win32-x64`) |
| `pnpm smoke` | Unzips and smoke-tests a packaged build with a bare `PATH` and empty `HOME` |

## Repository layout

- `packages/contract` — JSON Schema (`schema/homestudio.schema.json`) and generated TypeScript types. After editing the schema, run `pnpm generate`.
- `packages/engine` — Local Fastify server, store management, media prep, render queue, and HTTP API.
- `packages/app` — Entry point that wires the engine, first-run Setup page, and CLI (`hs`).
- `packages/ui` — React 19 + Vite + Tailwind CSS + shadcn/ui frontend.
- `packages/prep-modules` — Local audio/video analysis modules (speech-to-text, laughter, speaker detection).
- `packages/adapter-command` & `packages/adapter-browser` — Producer adapters.
- `docs/guide` — Plain HTML user guide served in-app at `/guide/`.
- `scripts/` — Packaging (`package.mjs`), smoke testing (`smoke.mjs`), and platform launchers.

Domain terms are documented in [CONTEXT.md](CONTEXT.md).

## Pull request guidelines

- Keep pull requests focused on one change.
- Run `pnpm typecheck` and the relevant tests (`pnpm test`, and `pnpm test:e2e` for UI changes) before opening a PR.
- If you edited `packages/contract/schema/homestudio.schema.json`, commit the regenerated `packages/contract/src/generated.ts` from `pnpm generate`.
- Never commit personal file paths, API keys, credentials, or real people's names in tests or fixtures.
- Follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
