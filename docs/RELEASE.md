# Release Checklist

Releases contain one file: an unsigned Windows MSI. macOS and Linux installers
are on the [roadmap](ROADMAP.md).

## 1. Prepare
- Set `version` in `apps/desktop/src-tauri/tauri.conf.json`. CI rejects a tag that does not match it.
- Write `docs/RELEASE_NOTES_X.Y.Z.md`.
- Check that `pnpm lint`, `pnpm build`, `pnpm test` and `pnpm test:e2e` pass.

## 2. Tag
```
git tag vX.Y.Z
git push origin vX.Y.Z
```
CI runs the tests, builds the MSI on Windows and creates a **draft** release with the MSI attached.

## 3. Test the installer
- Download the MSI from the draft release and install it on Windows.
- Go through the scenarios in [`QA_SMOKE_0.1.0.md`](QA_SMOKE_0.1.0.md) and save the results as a new file.

## 4. Publish
- Replace the generated text with your release notes. Mention that the installer is unsigned: SmartScreen shows a warning, and users choose “More info” → “Run anyway”.
- Publish the draft on GitHub.
- Update the download line in `README.md`.

## Build an installer without releasing
- In CI: run the CI workflow by hand from the Actions tab and download the `windows-msi` artifact. Pull requests that change `apps/desktop` produce it too.
- On Windows: run `pnpm install`, then `pnpm desktop:bundle`. The MSI is in `apps/desktop/src-tauri/target/release/bundle/msi/`.

## API keys
Vite embeds `VITE_*` values in the app, where anyone can read them. Installer builds therefore stop if `VITE_RAWG_KEY` is set in the environment or in a `.env` file in the repository root.

## Signing and updates
See [`CODE_SIGNING.md`](CODE_SIGNING.md). Neither is set up yet.

## Model files (Git LFS)
The `.gguf` files in `apps/desktop/src-tauri/models/` are only for the experimental `local-llm` Cargo feature. They are stored in Git LFS, which `.gitattributes` already configures. Run `git lfs install` once, then `git lfs pull` to download them.
