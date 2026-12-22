import { db, getSetting, notifyWishlistChanged, withoutSteamAmounts } from "@/db";

const SETTING = "steam.region";
const STORAGE_KEY = "steam_cc";

/** Sent on `window` after the region changed and the prices of the old one were dropped. */
export const STEAM_REGION_CHANGED = "gt:steam-region-changed";

/** The Steam store region from Settings, for example "tr". Every price is asked for in this region. */
export async function getSteamRegion(): Promise<string> {
  const stored = await getSetting<string>(SETTING);
  return (stored || localStorage.getItem(STORAGE_KEY) || "us").toLowerCase();
}

/**
 * Saves the region. Saved Steam prices don't say which region they are from, so a change drops them.
 * That includes the amounts on the wishlist: they come from a Steam sync or from a saved Steam price
 * (the button in Deals), and nobody can type one. What was paid for a game in the library stays.
 */
export async function setSteamRegion(next: string): Promise<void> {
  const changed = await db.transaction("rw", db.settings, db.steamPrices, db.wishlists, async () => {
    const changed = next !== (await getSteamRegion());
    if (changed) {
      await db.steamPrices.clear();
      await db.wishlists.toCollection().modify((item, ref) => {
        ref.value = withoutSteamAmounts(item);
      });
    }
    await db.settings.put({ key: SETTING, value: next });
    return changed;
  });
  localStorage.setItem(STORAGE_KEY, next);
  if (!changed) return;
  notifyWishlistChanged();
  window.dispatchEvent(new Event(STEAM_REGION_CHANGED));
}

/**
 * Runs `save` for prices that were asked for in `region`, unless another region was chosen meanwhile.
 * Returns whether it ran. The check and the save are one transaction, so a change can't slip in between.
 */
export async function saveForRegion(region: string, save: () => Promise<unknown>): Promise<boolean> {
  return db.transaction("rw", db.settings, db.steamPrices, db.wishlists, db.library, async () => {
    if ((await getSteamRegion()) !== region) return false;
    await save();
    return true;
  });
}
