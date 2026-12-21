# Game Tracker v0.1.1

## Summary
- Adds clearer RAWG key guidance (Settings reminder + quieter console logging).
- Improves CI by running Playwright against `vite preview`.
- No functional changes from 0.1.0; patch focuses on release ergonomics.

## Downloads
No installers were published for this version.

## Notes
- RAWG media requires `VITE_RAWG_KEY` in `.env.local` at the repository root when building locally.
- Models / `.gguf` assets remain Git LFS pointers; run `git lfs install` before cloning.
