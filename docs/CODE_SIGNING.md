# Code Signing & Updater Notes

Neither code signing nor automatic updates are set up yet. These are two separate things.

## Windows code signing
The MSI is unsigned, so SmartScreen warns about an unknown publisher. With a code-signing certificate:

```powershell
signtool sign /f path\to\cert.pfx /p YOUR_PASSWORD /tr "http://timestamp.digicert.com" /td sha256 /fd sha256 "Game Tracker_X.Y.Z_x64_en-US.msi"
```

## Updater
The app includes the Tauri updater plugin, but the update address and public key in `tauri.conf.json` are placeholders, so update checks fail. To set it up:

1. Run `pnpm -C apps/desktop tauri signer generate -w <path outside the repository>`. Keep the private key safe: without it, installed apps cannot be updated.
2. Put the generated public key in `plugins.updater.pubkey`.
3. Set `plugins.updater.endpoints` to an HTTPS address you control.
4. Set `bundle.createUpdaterArtifacts` to `true`, and provide the private key at build time through `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
5. Upload the installer, its signature and the update manifest to that address.

See the [Tauri updater guide](https://v2.tauri.app/plugin/updater/). Updater signatures do not remove the SmartScreen warning.
