import { db, WISHLIST_SOURCE_STEAM, type DealView, type SteamPriceRow, type WishlistItem } from "@/db";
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

/**
 * The newest amounts that are still true. Once a sale is over, everything fetched before its end is
 * out of date. The amounts and their currency come from one record, so a price never borrows another's.
 */
function currentOffer(offers: Offer[]): Offer | null {
  const now = Date.now();
  const ends = offers.map((offer) => timeOf(offer.saleEndISO));
  const lastEnd = Math.max(0, ...ends.filter((end) => end <= now));
  const valid = offers
    .filter((offer) => timeOf(offer.lastFetchedISO) >= lastEnd)
    .sort((a, b) => timeOf(b.lastFetchedISO) - timeOf(a.lastFetchedISO));
  const best = valid.find((offer) => offer.final != null) ?? valid[0];
  if (!best) return null;
  // The import look-up saves a price without its discount. A record with the same price may know it.
  const same = valid.filter((offer) => offer.final === best.final && offer.currency === best.currency);
  const discountPercent = best.discountPercent ?? same.find((offer) => offer.discountPercent != null)?.discountPercent ?? null;
  const running = [best, ...valid].find((offer) => timeOf(offer.saleEndISO) > now);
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
  wishlists?: WishlistItem | WishlistItem[] | null,
): DealView {
  const wishlistEntries = [wishlists ?? []].flat();
  const wishlist = wishlistEntries[0];
  const appid =
    wishlist?.appid ??
    identity?.appid ??
    price?.appid ??
    0;

  const title =
    wishlist?.title ??
    identity?.title ??
    `App ${appid}`;

  const criticScore = selectCriticScore(identity);
  const ttbMainH = identity?.ttbMedianMainH ?? library?.ttbMedianMainH ?? null;

  const offer = currentOffer(price ? [price, ...wishlistEntries] : wishlistEntries);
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
    saleEndISO,
    valuePerHour,
    wishlist: Boolean(wishlist),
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

export async function getDealView(appid: number): Promise<DealView | null> {
  const [wishlists, price, identity] = await Promise.all([
    db.wishlists.where("appid").equals(appid).toArray(),
    db.steamPrices.get(appid),
    db.identities.where("appid").equals(appid).first(),
  ]);
  let library: LibraryItem | null = null;
  if (identity) {
    library =
      (await db.library.where("identityId").equals(identity.id).first()) ?? null;
  }
  if (!wishlists.length && !price && !identity) {
    return null;
  }
  return toDealView(identity ?? null, library, price ?? null, groupWishlist(wishlists).get(appid));
}

export async function listDealViews(): Promise<DealView[]> {
  const wishlists = await db.wishlists.toArray();
  if (!wishlists.length) {
    return [];
  }

  const appIds = Array.from(new Set(wishlists.map((item) => item.appid)));
  const identities = appIds.length
    ? await db.identities.where("appid").anyOf(appIds).toArray()
    : [];
  const identityByAppId = new Map<number, Identity>();
  identities.forEach((identity) => {
    if (identity.appid != null) {
      identityByAppId.set(identity.appid, identity);
    }
  });

  const identityIds = identities.map((identity) => identity.id);
  const libraryRows = identityIds.length
    ? await db.library.where("identityId").anyOf(identityIds).toArray()
    : [];
  const libraryByIdentityId = new Map<string, LibraryItem>();
  libraryRows.forEach((row) => {
    libraryByIdentityId.set(row.identityId, row);
  });

  const priceRows = appIds.length
    ? await db.steamPrices.where("appid").anyOf(appIds).toArray()
    : [];
  const priceByAppId = new Map<number, SteamPriceRow>();
  priceRows.forEach((row) => {
    priceByAppId.set(row.appid, row);
  });

  const views = scoreDealsTogether(
    Array.from(groupWishlist(wishlists), ([appid, entries]) => {
      const identity = identityByAppId.get(appid) ?? null;
      const library = identity ? libraryByIdentityId.get(identity.id) ?? null : null;
      return toDealView(identity, library, priceByAppId.get(appid) ?? null, entries);
    }),
  );
  views.sort((a, b) => b.dealScore - a.dealScore);
  return views;
}
