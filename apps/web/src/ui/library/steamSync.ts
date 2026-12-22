import type { LibraryItem, Status } from "@tracker/core";
import { db, getSetting, setSetting, upsertSteamAchievementsRow } from "@/db";
import { fetchSteamPrice } from "@/desktop/bridge";
import {
  ensureSteamId,
  getOwnedGames,
  getPlayerAchievements,
  getRecentlyPlayed,
  type SteamOwnedGame,
  type SteamPlayerAchievements,
  type SteamRecentlyPlayed,
} from "@/desktop/steamBridge";
import { getSteamRegion } from "@/state/steamRegion";

/** The current Steam price in the person's own region, or null if Steam has none. */
export async function findSteamPrice(appid: number): Promise<{ price: number; currency: string } | null> {
  return fetchSteamPrice(appid, await getSteamRegion());
}

/** What Steam knows about the person and one game. */
export type SteamPlaytime = {
  steamid: string;
  /** What Settings had for it, which can be a profile name. */
  storedId: string;
  owned: SteamOwnedGame;
  achievements: SteamPlayerAchievements | null;
  recent: SteamRecentlyPlayed | undefined;
  fetchedISO: string;
};

/** The status that fits the playtime, starting from the one the person has. */
export function nextStatus(current: Status, hoursToBeat: number | null, { owned, achievements }: SteamPlaytime): Status {
  const playedMin = owned.playtimeForeverMin;
  const finished =
    (achievements != null && achievements.total > 0 && achievements.unlocked >= achievements.total) ||
    (hoursToBeat != null && playedMin / 60 >= hoursToBeat);
  if (finished) return current === "Abandoned" ? current : "Beaten";
  if (playedMin >= 60) return current === "Backlog" || current === "Owned" || current === "Wishlist" ? "Playing" : current;
  return current === "Backlog" || current === "Wishlist" ? "Owned" : current;
}

/** Asks Steam for playtime and achievements and saves nothing. `problem` is a message to show. */
export async function findSteamPlaytime(appid: number): Promise<SteamPlaytime | { problem: string }> {
  const storedId = await getSetting<string>("steam.myId");
  if (!storedId) return { problem: "Save your Steam ID in Settings first." };
  const { id: steamid } = await ensureSteamId(storedId);

  const owned = (await getOwnedGames(steamid, true)).find((game) => game.appId === appid);
  if (!owned) return { problem: "Steam has no playtime for this game. It may not be owned, or the profile is private." };

  // Achievements and recent play are extras: without them the status is judged by playtime alone.
  const achievements = owned.hasVisibleStats ? await getPlayerAchievements(steamid, appid).catch(() => null) : null;
  const recent = (await getRecentlyPlayed(steamid).catch(() => [])).find((game) => game.appId === appid);
  return { steamid, storedId, owned, achievements, recent, fetchedISO: new Date().toISOString() };
}

/** Saves what Steam said, inside the caller's transaction. Returns what changes on the library entry. */
export async function saveSteamPlaytime(
  entry: LibraryItem,
  { steamid, storedId, owned, achievements, recent, fetchedISO: lastFetchedISO }: SteamPlaytime,
): Promise<Partial<LibraryItem>> {
  const appid = owned.appId;
  if (steamid !== storedId) await setSetting("steam.myId", steamid);
  await db.steamOwned.put({
    steamid,
    appid,
    name: owned.name,
    playtimeForeverMin: owned.playtimeForeverMin,
    playtimeTwoWeeksMin: owned.playtimeTwoWeeksMin ?? null,
    lastPlayedAt: owned.lastPlayedAt ?? null,
    hasVisibleStats: owned.hasVisibleStats,
    iconHash: owned.iconHash ?? null,
    logoHash: owned.logoHash ?? null,
    playtimeWindowsMin: owned.playtimeWindowsMin ?? null,
    playtimeMacMin: owned.playtimeMacMin ?? null,
    playtimeLinuxMin: owned.playtimeLinuxMin ?? null,
    contentDescriptorIds: owned.contentDescriptorIds ?? null,
    lastFetchedISO,
  });

  if (achievements) {
    await upsertSteamAchievementsRow({
      steamid,
      appid,
      unlocked: achievements.unlocked,
      total: achievements.total,
      items: achievements.items.map((item) => ({
        apiName: item.apiName,
        achieved: item.achieved,
        unlockTime: item.unlockTime ?? null,
      })),
      lastFetchedISO: achievements.lastFetchedISO ?? lastFetchedISO,
    });
  }
  if (recent) {
    await db.steamRecent.put({
      steamid,
      appid,
      name: recent.name,
      playtimeTwoWeeksMin: recent.playtimeTwoWeeksMin ?? null,
      playtimeForeverMin: recent.playtimeForeverMin ?? null,
      lastPlayedAt: recent.lastPlayedAt ?? null,
      iconHash: recent.iconHash ?? null,
      logoHash: recent.logoHash ?? null,
      lastFetchedISO,
    });
  }

  return {
    playtimeForeverMin: owned.playtimeForeverMin,
    playtimeTwoWeeksMin: owned.playtimeTwoWeeksMin ?? null,
    lastPlayedAtISO: owned.lastPlayedAt ? new Date(owned.lastPlayedAt * 1000).toISOString() : null,
    services: [...new Set([...(entry.services ?? []), "Steam"])] as LibraryItem["services"],
    source: "steam",
    // An account the entry already has stays, as in an import.
    ...(entry.accountId ? {} : { accountId: "steam" }),
  };
}
