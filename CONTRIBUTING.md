## Contributing to Game Tracker

Thanks for your interest in contributing! This document explains how to set up the repo, run builds/tests, and make effective pull requests.

### Quick Setup
- Requirements: Node 22.13+, pnpm 10, stable Rust (for desktop)
- Install deps: `pnpm install`
- Web dev: `pnpm dev:web`
- Desktop dev: `pnpm desktop:dev`
- Lint: `pnpm lint`
- Unit tests: `pnpm test`
- Rust tests: `cargo test` in `apps/desktop/src-tauri`
- E2E tests (local):
  - `pnpm -C apps/web exec playwright install chromium` (once; add `--with-deps` on Linux)
  - `pnpm test:e2e`

### Code Style & Commits
- TypeScript strict mode; prefer explicit types on public exports
- `pnpm lint` must report no errors. Warnings mark existing issues; do not add new ones
- Keep changes focused; avoid large refactors in feature PRs
- Conventional Commits (e.g., `feat: …`, `fix(web): …`, `docs: …`)

### PR Checklist
- [ ] Lint and build pass (`pnpm lint`, `pnpm build`)
- [ ] Unit tests pass (`pnpm test`)
- [ ] Smoke test passes (`pnpm test:e2e`)
- [ ] For desktop changes: `cargo test` passes in `apps/desktop/src-tauri`
- [ ] Updated docs when user‑visible changes occur

### Where Things Live
- `apps/web` — React + Vite frontend (Dexie, Playwright tests)
- `apps/desktop` — Tauri v2 (Rust) desktop shell
- `packages/core` — Shared modules (CSV, normalizers, scoring, types)
- `docs` — Release notes, roadmap, QA, release guide

### Security & Privacy
- Don’t commit private API keys. Add your own in the app, in Settings, under Keys and data
- For development only, `VITE_RAWG_KEY` in `.env.local` in the repository root works too. See `.env.example`
- Respect third‑party API terms (RAWG/HLTB/Steam/OpenCritic/Metacritic)

### Reporting Issues
- Include repro steps, logs, and platform
- For security reports, see `SECURITY.md`
