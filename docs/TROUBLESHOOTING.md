## Troubleshooting

### RAWG key missing
- Symptom: console warns “RAWG API key (VITE_RAWG_KEY) is not configured.”
- Fix: set `VITE_RAWG_KEY=...` in `.env.local` at the repository root (not in `apps/web`), then restart the dev server

### Steam wishlist/library empty
- Symptom: importer reports private or sign‑in required
- Fix: set Steam library/wishlist to public temporarily, or sign in via desktop bridge

### Playwright E2E timeout
- Symptom: “Timed out waiting ... from config.webServer”
- Fix: free port 5173, which the test’s dev server needs, then run `pnpm test:e2e` again

### AI answers do not work
- Symptom: the desktop app reports that Ollama is not running or has no model
- Fix: install [Ollama](https://ollama.com), start it, and download a chat model, for example `ollama pull llama3.1`

### Tauri prerequisites
- Symptom: desktop build fails (platform toolchain missing)
- Fix: install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform and use stable Rust

### `Cannot find module '@tracker/core'`
- Symptom: the web build or dev server cannot resolve `@tracker/core`
- Fix: run `pnpm install`, which builds it, or `pnpm --filter @tracker/core build` after changing it

### Installer build stops because `VITE_RAWG_KEY` is set
- Symptom: `pnpm desktop:bundle` fails with “VITE_RAWG_KEY is set and would be embedded in the installer”
- Fix: unset it, or remove it from the `.env` files in the repository root, then build again

