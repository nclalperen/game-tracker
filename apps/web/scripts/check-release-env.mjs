// Vite embeds VITE_* values in the client bundle, so a key set while building
// an installer is readable by everyone who downloads it. `tauri build` sets
// TAURI_ENV_PLATFORM for the web build it runs; plain web builds are unaffected.
import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

if (process.env.TAURI_ENV_PLATFORM && loadEnv("production", repoRoot, "VITE_").VITE_RAWG_KEY) {
  console.error(
    "VITE_RAWG_KEY is set and would be embedded in the installer.\n" +
      "Unset it, or remove it from the .env files in the repository root, and build again.",
  );
  process.exit(1);
}
