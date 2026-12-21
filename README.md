# Game Tracker

**Open-source desktop + web app to track your PC game library, enrich it with metadata, plan play sessions, and spot great deals.**

[![CI](https://github.com/nclalperen/game-tracker/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nclalperen/game-tracker/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

| Library | Explore | Inline details |
| --- | --- | --- |
| ![Library](docs/images/library.png) | ![Explore](docs/images/explore.png) | ![Details](docs/images/details.png) |

**Download:** the next Windows installer is in preparation. Until it is released, [run from source](#quick-start).
There are no macOS or Linux installers yet.

## Features

- **Library import** from Steam and CSV, plus robust wishlist sync with clear
  errors for private profiles and sign-in issues
- **Metadata enrichment** with strict source precedence:
  - Covers: Steam → RAWG → IGDB → placeholder
  - Time-to-beat: HLTB vendor dataset → HLTB live → RAWG average
  - Scores: Metacritic vendor index → OpenCritic → RAWG aggregated
- **Deals page** (owned titles hidden by default) and AI-powered suggestions
  (desktop only; needs an AI backend you set up yourself)
- **Inline card details** that expand in place, fully keyboard accessible
- **Windows session logger**: now-playing detection and session history
- Dark mode, virtualized lists for large libraries, offline-first storage
  (IndexedDB via Dexie)

## Monorepo layout

```
apps/web        React + Vite + Dexie (IndexedDB) — the UI, also runs standalone in a browser
apps/desktop    Tauri v2 (Rust) desktop shell + native bridges
packages/core   shared logic: CSV parsing, normalizers, scoring, types
docs/           architecture, release, QA, and troubleshooting docs
```

## Quick start

Requirements: Node 22.13+ and pnpm 10. Desktop builds also need stable Rust and
the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
pnpm install          # install all workspace dependencies
pnpm dev:web          # web app at http://localhost:5173
pnpm build            # production web build
pnpm desktop:dev      # desktop app
pnpm desktop:bundle   # Windows installer (run on Windows)
```

### Environment & settings

- RAWG media requires a key: copy `.env.example` to `.env.local` in the
  repository root and set `VITE_RAWG_KEY`. An `.env.local` inside `apps/web` is
  not read. Never commit API keys. Vite embeds the key in the build, so
  installer builds stop if one is set.
- Steam region/language and per-vendor toggles are configurable in Settings.
- The experimental local LLM (`local-llm` Cargo feature) is off in normal
  builds. Only it needs the models, about 950 MB in Git LFS. To clone without
  them, set `GIT_LFS_SKIP_SMUDGE=1`.

## Testing

```bash
pnpm lint
pnpm test                                            # unit tests
pnpm -C apps/web exec playwright install chromium    # once; add --with-deps on Linux
pnpm test:e2e                                        # browser smoke test
```

CI runs the same commands on every pull request and on pushes to `main`.

## Releases

Tagging `vX.Y.Z` makes CI build the Windows installer and attach it to a draft
release. See
[`docs/RELEASE.md`](docs/RELEASE.md) for the checklist,
[`docs/CODE_SIGNING.md`](docs/CODE_SIGNING.md) for signing guidance, and
`docs/RELEASE_NOTES_*.md` for per-version notes.

## Architecture & docs

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — system diagram and data flow
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — near/mid/long-term plans
- [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) — common issues
- [`docs/THIRD_PARTY.md`](docs/THIRD_PARTY.md) — third-party notices

## Third-party APIs & data

RAWG (covers/media), HowLongToBeat (local dataset + optional live lookup),
Metacritic (vendor index compiled from CSV, personal use), Steam Web API
(prices/news), and OpenCritic (scores via the desktop bridge). Each upstream
project and dataset is governed by its own license and terms — review them
before distribution or commercial use. This app is intended for personal
library management.

## Contributing & license

PRs and issues are welcome — please keep changes focused and documented
(see [`CONTRIBUTING.md`](CONTRIBUTING.md)). Licensed under [MIT](LICENSE).
