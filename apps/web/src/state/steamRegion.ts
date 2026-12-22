import { db, getSetting } from "@/db";

const SETTING = "steam.region";
const STORAGE_KEY = "steam_cc";

/** The Steam store region from Settings, for example "tr". Every price is asked for in this region. */
export async function getSteamRegion(): Promise<string> {
  const stored = await getSetting<string>(SETTING);
  return (stored || localStorage.getItem(STORAGE_KEY) || "us").toLowerCase();
}

/** Saves the region. Saved Steam prices don't say which region they are from, so a change drops them. */
export async function setSteamRegion(next: string): Promise<void> {
  await db.transaction("rw", db.settings, db.steamPrices, async () => {
    if (next !== (await getSteamRegion())) await db.steamPrices.clear();
    await db.settings.put({ key: SETTING, value: next });
  });
  localStorage.setItem(STORAGE_KEY, next);
}
