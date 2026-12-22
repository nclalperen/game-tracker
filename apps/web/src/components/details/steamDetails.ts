import type { Identity } from "@tracker/core";
import {
  db,
  getSetting,
  getSteamAchievementsRow,
  getSteamNewsRow,
  getSteamOwnedRows,
  getSteamPlayerCountRow,
  getSteamPriceRow,
  getSteamRecentRows,
  getSteamSchemaRow,
  isSteamAchievementsStale,
  isSteamNewsStale,
  isSteamOwnedStale,
  isSteamPlayerCountStale,
  isSteamPriceStale,
  isSteamRecentStale,
  isSteamSchemaStale,
  upsertSteamAchievementsRow,
  upsertSteamNewsRow,
  upsertSteamPlayerCountRow,
  upsertSteamPriceRow,
  upsertSteamSchemaRow,
  type SteamAchievementItem,
  type SteamAchievementsRow,
  type SteamOwnedRow,
  type SteamRecentRow,
  type SteamSchemaEntry,
} from "@/db";
import { currentOffer, loadSavedPrices, type SavedPrices } from "@/deals/derive";
import { isTauri } from "@/desktop/bridge";
import {
  getCurrentPlayers,
  getNews,
  getOwnedGames,
  getPlayerAchievements,
  getPrice,
  getRecentlyPlayed,
  getSchemaForGame,
} from "@/desktop/steamBridge";
import { getSteamRegion, saveForRegion } from "@/state/steamRegion";
import type {
  SteamAchievementsView,
  SteamAchievementViewItem,
  SteamExtras,
  SteamPlaytimeSummary,
  SteamPriceSummary,
} from "./types";

/** The price comes from `loadSteamPrice`, because it can change while the rest is remembered. */
export type SteamExtrasButPrice = Omit<SteamExtras, "price">;

export const NO_STEAM_EXTRAS: SteamExtrasButPrice = {
  news: [],
  achievements: null,
  owned: null,
  recent: null,
  currentPlayers: null,
};

/** Reads a saved row and, when asked to, refreshes it first. A failed refresh keeps the saved row. */
async function readRow<T>(
  read: () => Promise<T | undefined>,
  refresh: { wanted: (row: T | undefined) => boolean; run: () => Promise<void> },
): Promise<T | undefined> {
  const row = await read();
  if (!refresh.wanted(row)) return row;
  try {
    await refresh.run();
    return await read();
  } catch {
    return row;
  }
}

/**
 * Steam data for one game, except its price. With `refresh: false` it only reads what is saved on
 * this device. Refreshing needs the desktop app, because the browser cannot call Steam.
 */
export async function loadSteamExtras(identity: Identity, opts: { refresh: boolean }): Promise<SteamExtrasButPrice> {
  const appid = identity.appid;
  if (!appid) return NO_STEAM_EXTRAS;
  const online = opts.refresh && isTauri;
  const now = () => new Date().toISOString();
  const steamId = await getSetting<string>("steam.myId").then(
    (stored) => stored ?? null,
    () => null,
  );

  const [newsRow, playersRow, schemaRow, ownedRow, recentRow, achievementsRow] = await Promise.all([
    readRow(() => getSteamNewsRow(appid), {
      wanted: (row) => online && isSteamNewsStale(row),
      run: async () => {
        const items = await getNews(appid, 6);
        await upsertSteamNewsRow({ appid, items: items ?? [], lastFetchedISO: now() });
      },
    }),
    readRow(() => getSteamPlayerCountRow(appid), {
      wanted: (row) => online && isSteamPlayerCountStale(row),
      run: async () => {
        const playerCount = await getCurrentPlayers(appid);
        if (playerCount == null) return;
        await upsertSteamPlayerCountRow({ appid, playerCount, lastFetchedISO: now() });
      },
    }),
    readRow(() => getSteamSchemaRow(appid), {
      wanted: (row) => online && isSteamSchemaStale(row),
      run: async () => {
        const schema = await getSchemaForGame(appid);
        if (!schema) return;
        await upsertSteamSchemaRow({
          appid,
          items: schema.items ?? [],
          lastFetchedISO: schema.lastFetchedISO ?? now(),
        });
      },
    }),
    steamId ? loadOwned(steamId, appid, online) : undefined,
    steamId ? loadRecent(steamId, appid, online) : undefined,
    steamId
      ? readRow(() => getSteamAchievementsRow(steamId, appid), {
          wanted: (row) => online && isSteamAchievementsStale(row),
          run: async () => {
            const fresh = await getPlayerAchievements(steamId, appid);
            if (!fresh) return;
            await upsertSteamAchievementsRow({
              steamid: steamId,
              appid,
              unlocked: fresh.unlocked,
              total: fresh.total,
              items: fresh.items.map((item) => ({
                apiName: item.apiName,
                achieved: item.achieved,
                unlockTime: item.unlockTime ?? null,
              })),
              lastFetchedISO: fresh.lastFetchedISO ?? now(),
            });
          },
        })
      : undefined,
  ]);

  return {
    news: Array.isArray(newsRow?.items) ? newsRow.items.slice(0, 6) : [],
    achievements: toAchievementsView(achievementsRow, schemaRow?.items ?? []),
    owned: toPlaytimeSummary(ownedRow),
    recent: toPlaytimeSummary(recentRow),
    currentPlayers: playersRow?.playerCount ?? null,
  };
}

function loadOwned(steamid: string, appid: number, online: boolean): Promise<SteamOwnedRow | undefined> {
  return readRow(async () => (await getSteamOwnedRows(steamid)).find((row) => row.appid === appid), {
    wanted: (row) => online && isSteamOwnedStale(row ? [row] : []),
    run: async () => {
      const game = (await getOwnedGames(steamid, true)).find((entry) => entry.appId === appid);
      if (!game) return;
      await db.steamOwned.put({
        steamid,
        appid,
        name: game.name,
        playtimeForeverMin: game.playtimeForeverMin,
        playtimeTwoWeeksMin: game.playtimeTwoWeeksMin ?? null,
        lastPlayedAt: game.lastPlayedAt ?? null,
        hasVisibleStats: game.hasVisibleStats,
        iconHash: game.iconHash ?? null,
        logoHash: game.logoHash ?? null,
        playtimeWindowsMin: game.playtimeWindowsMin ?? null,
        playtimeMacMin: game.playtimeMacMin ?? null,
        playtimeLinuxMin: game.playtimeLinuxMin ?? null,
        contentDescriptorIds: game.contentDescriptorIds ?? null,
        lastFetchedISO: new Date().toISOString(),
      });
    },
  });
}

function loadRecent(steamid: string, appid: number, online: boolean): Promise<SteamRecentRow | undefined> {
  return readRow(async () => (await getSteamRecentRows(steamid)).find((row) => row.appid === appid), {
    wanted: (row) => online && isSteamRecentStale(row),
    run: async () => {
      const game = (await getRecentlyPlayed(steamid)).find((entry) => entry.appId === appid);
      if (!game) return;
      await db.steamRecent.put({
        steamid,
        appid,
        name: game.name,
        playtimeTwoWeeksMin: game.playtimeTwoWeeksMin ?? null,
        playtimeForeverMin: game.playtimeForeverMin ?? null,
        lastPlayedAt: game.lastPlayedAt ?? null,
        iconHash: game.iconHash ?? null,
        logoHash: game.logoHash ?? null,
        lastFetchedISO: new Date().toISOString(),
      });
    },
  });
}

/** The price the Wishlist and Deals show too. Like them it shows none without a currency. */
function toSteamPriceSummary(saved: SavedPrices): SteamPriceSummary | null {
  const offer = currentOffer(saved);
  if (offer?.final == null || !offer.currency) return null;
  return {
    amount: offer.final / 100,
    currency: offer.currency.toUpperCase(),
    discountPercent: offer.discountPercent,
    lastFetchedISO: offer.lastFetchedISO,
    source: "steam",
  };
}

/** Whether amounts are saved, but none of them is true any more. */
function isOutdated(saved: SavedPrices): boolean {
  const any = saved.price != null || saved.wishlists.some((item) => item.final != null);
  return any && currentOffer(saved)?.final == null;
}

/**
 * The Steam price of one game by the rule of the Wishlist. `refresh` first asks Steam when the saved
 * price is old or incomplete, or with "outdated" only when a price is saved that isn't true any more.
 * Asking needs the desktop app. Without an answer the saved amounts stay as they are.
 */
export async function loadSteamPrice(
  identityId: string,
  { refresh }: { refresh: boolean | "outdated" },
): Promise<SteamPriceSummary | null> {
  const appid = (await db.identities.get(identityId))?.appid;
  if (!appid) return null;
  const saved = await loadSavedPrices(appid);
  const outdated = isOutdated(saved);
  const incomplete = isSteamPriceStale(saved.price ?? undefined) || saved.price?.discountPercent == null;
  if (!isTauri || !refresh || !(outdated || (refresh === true && incomplete))) return toSteamPriceSummary(saved);
  try {
    // The desktop side remembers a price for 3 days, also the one of a sale that is over.
    await refreshPrice(appid, saved.inLibrary, outdated);
  } catch {
    // What is saved still counts.
  }
  return toSteamPriceSummary(await loadSavedPrices(appid));
}

async function refreshPrice(appid: number, inLibrary: boolean, fresh: boolean): Promise<void> {
  const region = await getSteamRegion();
  const answer = await getPrice(appid, region, { fresh });
  if (!answer) return;
  await saveForRegion(region, async () => {
    const price = await getSteamPriceRow(appid);
    const wishlists = await db.wishlists.where("appid").equals(appid).toArray();
    // Only the discount is missing. An answer with another price is older than the saved one.
    const samePrice = price?.final === answer.final && price.currency === answer.currency;
    if (!isSteamPriceStale(price) && !samePrice && !isOutdated({ price, wishlists, inLibrary })) return;
    await upsertSteamPriceRow({
      appid,
      currency: answer.currency ?? "USD",
      initial: answer.initial ?? answer.final ?? 0,
      final: answer.final ?? answer.initial ?? 0,
      discountPercent: answer.discountPercent ?? 0,
      lastFetchedISO: answer.lastFetchedISO ?? new Date().toISOString(),
    });
  });
}

function toPlaytimeSummary(row: SteamOwnedRow | SteamRecentRow | undefined | null): SteamPlaytimeSummary | null {
  if (!row) return null;
  const foreverValue = Number(row.playtimeForeverMin);
  const twoWeeksValue = Number(row.playtimeTwoWeeksMin);
  const lastPlayed =
    row.lastPlayedAt != null && Number.isFinite(row.lastPlayedAt)
      ? new Date(row.lastPlayedAt * 1000).toISOString()
      : null;
  return {
    playtimeForeverMin: Number.isFinite(foreverValue) ? foreverValue : null,
    playtimeTwoWeeksMin: Number.isFinite(twoWeeksValue) ? twoWeeksValue : null,
    lastPlayedAtISO: lastPlayed,
  };
}

function toAchievementsView(
  row: SteamAchievementsRow | undefined,
  schemaEntries: SteamSchemaEntry[] | undefined,
): SteamAchievementsView | null {
  if (!row) return null;
  const lookup = new Map<string, SteamSchemaEntry>();
  if (Array.isArray(schemaEntries)) {
    for (const entry of schemaEntries) {
      if (!entry?.apiName) continue;
      lookup.set(entry.apiName.toLowerCase(), entry);
    }
  }
  const items: SteamAchievementViewItem[] = (row.items ?? []).map((item: SteamAchievementItem) => {
    const key = item.apiName?.toLowerCase?.() ?? "";
    const schema = lookup.get(key) ?? lookup.get(item.apiName ?? "");
    return {
      apiName: item.apiName,
      achieved: Boolean(item.achieved),
      unlockTime: item.unlockTime ?? null,
      displayName: schema?.displayName ?? item.apiName,
      description: schema?.description ?? null,
      icon: schema?.icon ?? null,
      iconGray: schema?.iconGray ?? null,
    };
  });
  return {
    unlocked: row.unlocked ?? 0,
    total: row.total ?? items.length,
    items,
  };
}
