/**
 * Preferences that live in localStorage instead of the database.
 *
 * This is an allowlist on purpose: backups copy whatever it matches, so a key
 * that must stay on the device (a credential, the first-run flag) is left out
 * simply by not being listed.
 */
const PREFERENCE_KEYS = new Set([
  "card_size",
  "covers_enabled",
  "gt.theme",
  "hltb_enabled",
  "igdb_enabled",
  "mc_vendor_enabled",
  "oc_enabled",
  "rawg_enabled",
  "steam_cc",
  "steam_lang",
]);

const VENDOR_FLAG = /^vendor:[a-z]+:enabled$/;

function isPreferenceKey(key: string): boolean {
  return PREFERENCE_KEYS.has(key) || VENDOR_FLAG.test(key);
}

export function readPreferences(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of Object.keys(localStorage)) {
    if (!isPreferenceKey(key)) continue;
    const value = localStorage.getItem(key);
    if (value !== null) result[key] = value;
  }
  return result;
}

export function clearPreferences(): void {
  for (const key of Object.keys(localStorage)) {
    if (isPreferenceKey(key)) localStorage.removeItem(key);
  }
}

/** Replace the stored preferences. Keys this app does not own are ignored. */
export function replacePreferences(next: Record<string, unknown>): void {
  clearPreferences();
  for (const [key, value] of Object.entries(next)) {
    if (isPreferenceKey(key) && typeof value === "string") {
      localStorage.setItem(key, value);
    }
  }
}
