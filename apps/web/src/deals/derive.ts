import { db, isSteamPriceStale, WISHLIST_SOURCE_STEAM, type DealView, type SteamPriceRow, type WishlistItem } from "@/db";
import type { Identity, LibraryItem } from "@tracker/core";
import { computeDealScore, typicalValuePerHour } from "@tracker/core";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function selectCriticScore(identity: Identity | null | undefined): number | null {
  if (!identity) return null;
  if (identity.criticScoreSource === "metacritic" && identity.mcScore != null) {
    return identity.mcScore;
  }
  if (identity.criticScoreSource === "opencritic" && identity.ocScore != null) {
    return identity.ocScore;
  }
  return identity.mcScore ?? identity.ocScore ?? null;
}

function computeValuePerHour(finalMinor?: number | null, ttbMainH?: number | null): number | null {
  if (finalMinor == null || finalMinor <= 0) return null;
  if (ttbMainH == null || ttbMainH <= 0) return null;
  const finalMajor = finalMinor / 100;
  const value = finalMajor / ttbMainH;
  if (!Number.isFinite(value)) return null;
  return Number(value.toFixed(2));
}

function computeSaleEndsInDays(saleEndISO?: string | null): number | null {
  if (!saleEndISO) return null;
  const saleEnd = Date.parse(saleEndISO);
  if (Number.isNaN(saleEnd)) return null;
  const diff = saleEnd - Date.now();
  if (diff <= 0) return null;
  return Number((diff / ONE_DAY_MS).toFixed(2));
}

const timeOf = (iso?: string | null): number => {
  const time = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(time) ? 0 : time;
};

/** What Steam said about a price, saved for the game or on one of its wishlist entries. */
type Offer = Pick<SteamPriceRow | WishlistItem, "currency" | "initial" | "final" | "discountPercent" | "lastFetchedISO"> & {
  saleEndISO?: string | null;
};

/** What is saved on this device about the Steam price of one game. */
export type SavedPrices = {
  price?: SteamPriceRow | null;
  wishlists: WishlistItem[];
  inLibrary: boolean;
};

/**
 * An old price of a game nobody has or wished for back then, such as one deleted from the library.
 * Nothing updates it any more. A wish without a date never counts as "back then". A price without
 * a date has no known age, so a wish is enough to keep it.
 */
function isLeftover({ price, wishlists, inLibrary }: SavedPrices): boolean {
  if (!price || inLibrary || !isSteamPriceStale(price)) return false;
  const fetched = timeOf(price.lastFetchedISO);
  return !wishlists.some((item) => {
    const added = timeOf(item.addedAtISO);
    return !fetched || (added > 0 && added <= fetched);
  });
}

/**
 * The Steam price every page shows: the newest amounts that are still true. Once a sale is over,
 * everything fetched before its end is out of date, and a leftover price never counts.
 * The amounts and their currency come from one record, so a price never borrows another's.
 */
export function currentOffer(saved: SavedPrices): Offer | null {
  const { price, wishlists } = saved;
  const now = Date.now();
  // A sale end saved with the Steam price is only about that price: the wishlist may know better by now.
  const priceEnd = timeOf(price?.saleEndISO);
  const priceOver = priceEnd <= now && timeOf(price?.lastFetchedISO) < priceEnd;
  const offers: Offer[] = price && !priceOver && !isLeftover(saved) ? [price, ...wishlists] : wishlists;
  const ends = wishlists.map((item) => timeOf(item.saleEndISO));
  const lastEnd = Math.max(0, ...ends.filter((end) => end <= now));
  const valid = offers
    .filter((offer) => timeOf(offer.lastFetchedISO) >= lastEnd)
    .sort((a, b) => timeOf(b.lastFetchedISO) - timeOf(a.lastFetchedISO));
  const best = valid.find((offer) => offer.final != null) ?? valid[0];
  if (!best) return null;
  // The import look-up saves a price without its discount. A record with the same price may know it.
  const same = valid.filter((offer) => offer.final === best.final && offer.currency === best.currency);
  const discountPercent = best.discountPercent ?? same.find((offer) => offer.discountPercent != null)?.discountPercent ?? null;
  const running = [best, ...valid.filter((offer) => offer !== price)].find((offer) => timeOf(offer.saleEndISO) > now);
  return { ...best, discountPercent, saleEndISO: discountPercent === 0 ? null : (running?.saleEndISO ?? null) };
}

/** The wishlist entries of each game. The person's own entry comes before the one from a Steam sync. */
export function groupWishlist(items: WishlistItem[]): Map<number, WishlistItem[]> {
  const byAppId = new Map<number, WishlistItem[]>();
  for (const item of items) {
    const entries = byAppId.get(item.appid) ?? [];
    if (item.source === WISHLIST_SOURCE_STEAM) entries.push(item);
    else entries.unshift(item);
    byAppId.set(item.appid, entries);
  }
  return byAppId;
}

export function toDealView(
  identity: Identity | null | undefined,
  library: LibraryItem | null | undefined,
  price: SteamPriceRow | null | undefined,
  /** One entry, or all entries of the game with the one to name it after first. */
  wishlist: WishlistItem | WishlistItem[] | null | undefined,
  /** Entries just taken off the wishlist. They still give the game its name. */
  removed: WishlistItem[] = [],
): DealView {
  const wishlists = [wishlist ?? []].flat();
  const appid =
    wishlists[0]?.appid ??
    removed[0]?.appid ??
    identity?.appid ??
    price?.appid ??
    0;

  const title =
    wishlists[0]?.title ??
    removed[0]?.title ??
    identity?.title ??
    `App ${appid}`;

  const criticScore = selectCriticScore(identity);
  const ttbMainH = identity?.ttbMedianMainH ?? library?.ttbMedianMainH ?? null;

  const offer = currentOffer({ price, wishlists, inLibrary: Boolean(library) });
  const priceFinal = offer?.final ?? null;
  const priceInitial = offer?.initial ?? null;
  const currency = offer?.currency ?? null;
  const discountPercentRaw = offer?.discountPercent ?? null;
  const discountPercent =
    discountPercentRaw != null ? Math.max(0, Math.min(100, discountPercentRaw)) : null;

  const saleEndISO = offer?.saleEndISO ?? null;
  const valuePerHour = computeValuePerHour(priceFinal, ttbMainH);

  const view = {
    appid,
    title,
    inLibrary: Boolean(library),
    installed: Boolean(library?.installed),
    identityId: identity?.id ?? null,
    currency,
    criticScore,
    ttbMainH,
    priceFinal,
    priceInitial,
    discountPercent,
    priceFetchedISO: offer?.final != null && offer.currency && timeOf(offer.lastFetchedISO) ? offer.lastFetchedISO : null,
    saleEndISO,
    valuePerHour,
    wishlist: wishlists.length > 0,
  };
  return { ...view, dealScore: scoreDeal(view, null) };
}

function scoreDeal(view: Omit<DealView, "dealScore">, typicalPerHour: number | null): number {
  return computeDealScore({
    discountPercent: view.discountPercent,
    priceFinal: view.priceFinal,
    valuePerHour: view.valuePerHour,
    typicalValuePerHour: typicalPerHour,
    criticScore: view.criticScore,
    installed: view.installed,
    inLibrary: view.inLibrary,
    wishlist: view.wishlist,
    saleEndsInDays: computeSaleEndsInDays(view.saleEndISO),
  });
}

/**
 * Scores a list of deals together, so each price per hour is judged against the
 * others in its own currency. One deal on its own has nothing to compare with,
 * so `toDealView` leaves value out of its score.
 */
export function scoreDealsTogether(views: DealView[]): DealView[] {
  const typical = typicalValuePerHour(views);
  return views.map((view) => ({
    ...view,
    dealScore: scoreDeal(view, typical.get((view.currency ?? "").trim().toUpperCase()) ?? null),
  }));
}

type SavedGame = {
  identity: Identity | null;
  library: LibraryItem | null;
  price: SteamPriceRow | null;
  wishlists: WishlistItem[];
};

/** What is saved about these games. A game counts as owned when any of its records is in the library. */
async function loadSavedGames(appIds: number[]): Promise<Map<number, SavedGame>> {
  const [identities, prices, wishlists] = await Promise.all([
    db.identities.where("appid").anyOf(appIds).toArray(),
    db.steamPrices.where("appid").anyOf(appIds).toArray(),
    db.wishlists.where("appid").anyOf(appIds).toArray(),
  ]);
  const copies = await db.library.where("identityId").anyOf(identities.map((identity) => identity.id)).toArray();
  const libraryByIdentityId = new Map(copies.map((row) => [row.identityId, row]));
  const priceByAppId = new Map(prices.map((row) => [row.appid, row]));
  const wishlistByAppId = groupWishlist(wishlists);

  const identityByAppId = new Map<number, Identity>();
  for (const identity of identities) {
    const known = identityByAppId.get(identity.appid!);
    if (known && libraryByIdentityId.has(known.id) && !libraryByIdentityId.has(identity.id)) continue;
    identityByAppId.set(identity.appid!, identity);
  }

  return new Map(
    appIds.map((appid) => {
      const identity = identityByAppId.get(appid) ?? null;
      const library = identity ? (libraryByIdentityId.get(identity.id) ?? null) : null;
      return [appid, { identity, library, price: priceByAppId.get(appid) ?? null, wishlists: wishlistByAppId.get(appid) ?? [] }];
    }),
  );
}

/** What `currentOffer` needs to know about one game. */
export async function loadSavedPrices(appid: number): Promise<SavedPrices> {
  const { library, price, wishlists } = (await loadSavedGames([appid])).get(appid)!;
  return { price, wishlists, inLibrary: Boolean(library) };
}

export async function getDealView(appid: number, removed: WishlistItem[] = []): Promise<DealView | null> {
  const { identity, library, price, wishlists } = (await loadSavedGames([appid])).get(appid)!;
  if (!wishlists.length && !price && !identity && !removed.length) {
    return null;
  }
  return toDealView(identity, library, price, wishlists, removed);
}

/** Every game on the wishlist, best deal first. */
export async function listDealViews(): Promise<DealView[]> {
  const appIds = new Set((await db.wishlists.toArray()).map((item) => item.appid));
  const games = await loadSavedGames([...appIds]);
  const views = scoreDealsTogether(
    Array.from(games.values(), ({ identity, library, price, wishlists }) => toDealView(identity, library, price, wishlists)),
  );
  views.sort((a, b) => b.dealScore - a.dealScore);
  return views;
}
