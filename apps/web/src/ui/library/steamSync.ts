import type { LibraryItem, Status } from "@tracker/core";
import { db, getSetting, setSetting, upsertSteamAchievementsRow } from "@/db";
import { fetchSteamPrice } from "@/desktop/bridge";
import { ensureSteamId, getOwnedGames, getPlayerAchievements, getRecentlyPlayed } from "@/desktop/steamBridge";
import { resetSteamUser } from "./detailsModule";
import { hoursToBeat, type Row } from "./rows";

const FALLBACK_REGIONS = ["us", "gb", "eu", "de", "fr", "tr", "jp", "au"];

/** The current Steam price, first in the person's own region and then in the fallback ones. */
export async function findSteamPrice(appid: number): Promise<{ price: number; currency: string } | null> {
  const own = (localStorage.getItem("steam_cc") || "us").toLowerCase();
  for (const region of new Set([own, ...FALLBACK_REGIONS])) {
    const result = await fetchSteamPrice(appid, region).catch(() => null);
    if (result) return result;
  }
  return null;
}

function nextStatus(current: Status, playedMin: number, finished: boolean): Status {
  if (finished) return current === "Abandoned" ? current : "Beaten";
  if (playedMin >= 60) return current === "Backlog" || current === "Owned" || current === "Wishlist" ? "Playing" : current;
  return current === "Backlog" || current === "Wishlist" ? "Owned" : current;
}

/** Copies playtime, achievements and status from the person's Steam account. Returns a message to show. */
export async function syncSteamPlaytime(row: Row, appid: number): Promise<{ message: string; status?: Status }> {
  const storedId = await getSetting<string>("steam.myId");
  if (!storedId) return { message: "Save your Steam ID in Settings first." };
  const { id: steamid } = await ensureSteamId(storedId);
  if (steamid !== storedId) await setSetting("steam.myId", steamid);
  resetSteamUser(steamid);

  const owned = (await getOwnedGames(steamid, true)).find((game) => game.appId === appid);
  if (!owned) return { message: "Steam has no playtime for this game. It may not be owned, or the profile is private." };

  const lastFetchedISO = new Date().toISOString();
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

  // Achievements and recent play are extras: without them the status is judged by playtime alone.
  const achievements = owned.hasVisibleStats ? await getPlayerAchievements(steamid, appid).catch(() => null) : null;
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
  const recent = (await getRecentlyPlayed(steamid).catch(() => [])).find((game) => game.appId === appid);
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

  const hours = hoursToBeat(row);
  const finished =
    (achievements != null && achievements.total > 0 && achievements.unlocked >= achievements.total) ||
    (hours != null && owned.playtimeForeverMin / 60 >= hours);
  const status = nextStatus(row.status, owned.playtimeForeverMin, finished);
  const changes: Partial<LibraryItem> = {
    playtimeForeverMin: owned.playtimeForeverMin,
    playtimeTwoWeeksMin: owned.playtimeTwoWeeksMin ?? null,
    lastPlayedAtISO: owned.lastPlayedAt ? new Date(owned.lastPlayedAt * 1000).toISOString() : null,
    services: [...new Set([...(row.services ?? []), "Steam"])] as LibraryItem["services"],
    source: "steam",
    status,
  };
  if (row.accountId?.toLowerCase() !== "steam") changes.accountId = "steam";
  await db.library.update(row.id, changes);

  return status === row.status
    ? { message: "Steam playtime updated." }
    : { message: `Steam playtime updated. Status is now ${status}.`, status };
}
