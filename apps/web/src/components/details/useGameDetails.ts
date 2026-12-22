import { useEffect, useMemo, useState } from "react";
import { db } from "@/db";
import { STEAM_REGION_CHANGED } from "@/state/steamRegion";
import { isVendorEnabled } from "@/state/vendorFlags";
import { loadRawg, readCachedRawg } from "./rawgDetails";
import { loadSteamExtras, loadSteamPrice, type SteamExtrasButPrice } from "./steamDetails";
import { buildViewModel, type DetailsSources, type VendorFlags } from "./viewModel";
import type { GameDetailsData, SteamPriceSummary } from "./types";

/** The Steam price is kept apart: it is read again each time, while the rest is remembered. */
type SourcesButPrice = Omit<DetailsSources, "steam"> & { steam: SteamExtrasButPrice };

const MEMORY_CACHE_MAX = 20;
const MEMORY_CACHE_TTL_MS = 5 * 60 * 1000;
const PREFETCH_COOLDOWN_MS = 3000;

const memory = new Map<string, { sources: SourcesButPrice; timestamp: number }>();
const pendingPrefetch = new Set<string>();
const reloadListeners = new Set<(id: string | null) => void>();
let lastOpened: { id: string; time: number } | null = null;

// Open details show the Steam price of the old region.
window.addEventListener(STEAM_REGION_CHANGED, () => {
  memory.clear();
  reloadListeners.forEach((listener) => listener(null));
});

export class GameNotFoundError extends Error {}

function remember(id: string, sources: SourcesButPrice) {
  memory.delete(id);
  memory.set(id, { sources, timestamp: Date.now() });
  const oldest = memory.keys().next().value;
  if (memory.size > MEMORY_CACHE_MAX && oldest) memory.delete(oldest);
}

function recall(id: string): SourcesButPrice | undefined {
  const entry = memory.get(id);
  if (!entry) return undefined;
  if (Date.now() - entry.timestamp > MEMORY_CACHE_TTL_MS) {
    memory.delete(id);
    return undefined;
  }
  return entry.sources;
}

/** Everything saved on this device for one game. No network, so it works offline and without keys. */
async function loadLocal(identityId: string): Promise<SourcesButPrice> {
  const identity = await db.identities.get(identityId);
  if (!identity) throw new GameNotFoundError("This game is no longer in your library.");
  const [libraryItems, rawg, steam] = await Promise.all([
    db.library.where("identityId").equals(identityId).toArray(),
    readCachedRawg(identity),
    loadSteamExtras(identity, { refresh: false }),
  ]);
  return { identity, libraryItems, rawg, rawgStatus: "loading", steam };
}

export function markGameDetailsOpened(id: string) {
  lastOpened = { id, time: Date.now() };
}

/** Warms the RAWG entry for a game that is likely to be opened next. */
export function prefetchGameDetails(id: string) {
  if (!id || !isVendorEnabled("rawg")) return;
  if (lastOpened?.id === id && Date.now() - lastOpened.time < PREFETCH_COOLDOWN_MS) return;
  if (recall(id) || pendingPrefetch.has(id)) return;
  pendingPrefetch.add(id);
  void db.identities
    .get(id)
    .then((identity) => (identity ? loadRawg(identity, { media: false }) : undefined))
    .catch(() => undefined)
    .finally(() => pendingPrefetch.delete(id));
}

/** Drops what is remembered for a game. Open details reload themselves. */
export function invalidateGameDetails(id: string): void {
  if (!id) return;
  memory.delete(id);
  reloadListeners.forEach((listener) => listener(id));
}

let lastSteamUserId: string | null = null;

export function resetSteamUserIdCache(next?: string | null): void {
  const normalized = next ?? null;
  if (lastSteamUserId === normalized) return;
  lastSteamUserId = normalized;
  memory.clear();
  reloadListeners.forEach((listener) => listener(null));
}

export type GameDetailsState =
  | { status: "loading" }
  | { status: "ready"; data: GameDetailsData }
  | { status: "error"; notFound: boolean };

type LoadState = { id: string; sources?: SourcesButPrice; error?: unknown };

/**
 * Shows local data as soon as it is read, then adds RAWG and Steam when they answer.
 * Only a problem with the local data is an error.
 */
export function useGameDetails(
  identityId: string,
  flags: VendorFlags,
): { state: GameDetailsState; retry: () => void } {
  const [load, setLoad] = useState<LoadState>({ id: identityId });
  const [price, setPrice] = useState<{ id: string; value: SteamPriceSummary | null }>({ id: identityId, value: null });
  const [attempt, setAttempt] = useState(0);
  const { rawgEnabled, metacriticEnabled } = flags;

  useEffect(() => {
    const listener = (id: string | null) => {
      if (id === null || id === identityId) setAttempt((count) => count + 1);
    };
    reloadListeners.add(listener);
    return () => {
      reloadListeners.delete(listener);
    };
  }, [identityId]);

  useEffect(() => {
    let cancelled = false;
    const showPrice = async (refresh: boolean | "outdated") => {
      const value = await loadSteamPrice(identityId, { refresh });
      if (!cancelled) setPrice({ id: identityId, value });
    };
    const showSavedPrice = () => void showPrice(false).catch(() => undefined);
    window.addEventListener("gt:wishlist-updated", showSavedPrice);

    async function run() {
      const known = recall(identityId);
      let [sources] = await Promise.all([known ?? loadLocal(identityId), showPrice(false)]);
      const publish = (patch: Partial<SourcesButPrice>) => {
        sources = { ...sources, ...patch };
        if (!cancelled) setLoad({ id: identityId, sources });
      };
      publish({});
      if (known) return void (await showPrice("outdated").catch(() => undefined));

      const [rawgResult] = await Promise.all([
        rawgEnabled ? loadRawg(sources.identity, { media: true }) : undefined,
        loadSteamExtras(sources.identity, { refresh: true }).then(
          (steam) => publish({ steam }),
          () => undefined,
        ),
        showPrice(true).catch(() => undefined),
      ]);
      if (!rawgResult) return;
      publish({ rawg: rawgResult.rawg, rawgStatus: rawgResult.status });
      // Without an answer nothing is remembered, so opening the game again tries once more.
      const answered = rawgResult.status === "ready" || rawgResult.status === "not-found";
      if (!cancelled && answered) remember(identityId, sources);
    }

    run().catch((error: unknown) => {
      if (!(error instanceof GameNotFoundError)) console.error("Failed to load game details", error);
      if (!cancelled) setLoad({ id: identityId, error });
    });
    return () => {
      cancelled = true;
      window.removeEventListener("gt:wishlist-updated", showSavedPrice);
    };
  }, [identityId, rawgEnabled, attempt]);

  const state = useMemo<GameDetailsState>(() => {
    if (load.id !== identityId) return { status: "loading" };
    if (load.error) return { status: "error", notFound: load.error instanceof GameNotFoundError };
    if (!load.sources) return { status: "loading" };
    const steam = { ...load.sources.steam, price: price.id === identityId ? price.value : null };
    return { status: "ready", data: buildViewModel({ ...load.sources, steam }, { rawgEnabled, metacriticEnabled }) };
  }, [load, price, identityId, rawgEnabled, metacriticEnabled]);

  const retry = () => {
    memory.delete(identityId);
    setAttempt((count) => count + 1);
  };

  return { state, retry };
}
