# Code Signing & Updates

Neither is set up yet.

## Windows code signing
The MSI is unsigned, so SmartScreen warns about an unknown publisher. With a code-signing certificate:

```powershell
signtool sign /f path\to\cert.pfx /p YOUR_PASSWORD /tr "http://timestamp.digicert.com" /td sha256 /fd sha256 "Game Tracker_X.Y.Z_x64_en-US.msi"
```

## Updates
The app does not update itself; users install a new MSI. Automatic updates would need the [Tauri updater plugin](https://v2.tauri.app/plugin/updater/), a signing key pair and an update server. Updater signatures would not remove the SmartScreen warning.
