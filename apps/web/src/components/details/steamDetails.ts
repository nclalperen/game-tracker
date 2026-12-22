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
  type SteamPriceRow,
  type SteamRecentRow,
  type SteamSchemaEntry,
} from "@/db";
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

export const NO_STEAM_EXTRAS: SteamExtras = {
  price: null,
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
 * Steam data for one game. With `refresh: false` it only reads what is saved on
 * this device. Refreshing needs the desktop app, because the browser cannot call Steam.
 */
export async function loadSteamExtras(identity: Identity, opts: { refresh: boolean }): Promise<SteamExtras> {
  const appid = identity.appid;
  if (!appid) return NO_STEAM_EXTRAS;
  const online = opts.refresh && isTauri;
  const now = () => new Date().toISOString();
  const steamId = await getSetting<string>("steam.myId").then(
    (stored) => stored ?? null,
    () => null,
  );

  const [priceRow, newsRow, playersRow, schemaRow, ownedRow, recentRow, achievementsRow] = await Promise.all([
    readRow(() => getSteamPriceRow(appid), {
      wanted: (row) => online && (isSteamPriceStale(row) || row?.discountPercent == null),
      run: async () => {
        const region = await getSteamRegion();
        const fresh = await getPrice(appid, region);
        if (!fresh) return;
        await saveForRegion(region, async () => {
          const saved = await getSteamPriceRow(appid);
          // Only the discount is missing. An answer with another price is older than the saved one.
          const samePrice = saved?.final === fresh.final && saved.currency === fresh.currency;
          if (!isSteamPriceStale(saved) && !samePrice) return;
          await upsertSteamPriceRow({
            appid,
            currency: fresh.currency ?? "USD",
            initial: fresh.initial ?? fresh.final ?? 0,
            final: fresh.final ?? fresh.initial ?? 0,
            discountPercent: fresh.discountPercent ?? 0,
            lastFetchedISO: fresh.lastFetchedISO ?? now(),
          });
        });
      },
    }),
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
    price: toSteamPriceSummary(priceRow),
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

function toSteamPriceSummary(row: SteamPriceRow | undefined): SteamPriceSummary | null {
  if (!row) return null;
  const final = Number(row.final);
  if (!Number.isFinite(final)) {
    return null;
  }
  const currency = (row.currency ?? "").toUpperCase();
  return {
    amount: final / 100,
    currency,
    discountPercent: Number.isFinite(row.discountPercent) ? row.discountPercent : null,
    lastFetchedISO: row.lastFetchedISO,
    source: "steam",
  };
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
