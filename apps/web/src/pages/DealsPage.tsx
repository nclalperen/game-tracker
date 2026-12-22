import { useCallback, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import {
  addWishlistItem,
  db,
  removeWishlistItem,
  restoreWishlistItems,
  WISHLIST_SOURCE_USER,
  withoutSteamAmounts,
  type DealView,
  type WishlistItem,
} from "@/db";
import { currentOffer, getDealView, listDealViews, scoreDealsTogether } from "@/deals/derive";
import { useWishlistSnapshot } from "@/hooks/useWishlistSnapshot";
import { getSteamRegion, saveForRegion } from "@/state/steamRegion";
import { formatMoney, formatPriceFromMinor } from "@/utils/currency";

const MAX_DEALS = 50;

/** The person's own entries for one game, as this page last saw them, and the region of their amounts. */
type HeldWish = { region: string; items: WishlistItem[]; removedElsewhere?: boolean };

/** The person's own wishlist entries by game: all of them, or those of one game. */
async function readOwnWishes(appid?: number): Promise<Map<number, HeldWish>> {
  return db.transaction("r", db.settings, db.wishlists, async () => {
    const region = await getSteamRegion();
    const items = await db.wishlists.where("source").equals(WISHLIST_SOURCE_USER).toArray();
    const held = new Map<number, HeldWish>();
    for (const item of items) {
      if (appid != null && item.appid !== appid) continue;
      held.set(item.appid, { region, items: [...(held.get(item.appid)?.items ?? []), item] });
    }
    return held;
  });
}

/** Puts entries back as they were. If a newer one was made meanwhile, that one stays. */
async function putBack({ region, items, removedElsewhere }: HeldWish): Promise<void> {
  const outdated = removedElsewhere && currentOffer({ wishlists: items, inLibrary: false })?.final == null;
  const entries = outdated ? items.map(withoutSteamAmounts) : items;
  const restored = await saveForRegion(region, () => restoreWishlistItems(entries));
  // The amounts are from a region that was left meanwhile.
  if (!restored) await restoreWishlistItems(items.map(withoutSteamAmounts));
}

function formatSaleEnds(iso?: string | null): string {
  if (!iso) return "—";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "—";
  const diff = parsed - Date.now();
  if (diff <= 0) return "—";
  const days = diff / (24 * 60 * 60 * 1000);
  return `${days.toFixed(days >= 2 ? 0 : 1)}d`;
}

export default function DealsPage(): JSX.Element {
  const [deals, setDeals] = useState<DealView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [pendingWishlistAppIds, setPendingWishlistAppIds] = useState<Set<number>>(new Set());

  // What was taken off the wishlist here. Its card stays until the page is left, so it can be put back.
  const takenOff = useRef(new Map<number, HeldWish>());
  // The entries as last read here. Another tab may take one off, and this page can still put it back.
  const lastSeen = useRef(new Map<number, HeldWish>());
  const [withoutSteamNumber, setWithoutSteamNumber] = useState(0);

  const { manual: manualWishlistAppIds, all: allWishlistAppIds, refresh: refreshWishlist } =
    useWishlistSnapshot((message) => setError(message));

  useEffect(() => {
    let cancelled = false;
    const loadDeals = async () => {
      setLoading(true);
      setError(null);
      try {
        const [wished, ownWishes] = await Promise.all([listDealViews(), readOwnWishes()]);
        if (cancelled) return;
        lastSeen.current = ownWishes;
        for (const appid of ownWishes.keys()) takenOff.current.delete(appid);
        const listed = new Set(wished.map((view) => view.appid));
        const off = [...takenOff.current].filter(([appid]) => !listed.has(appid));
        const kept = await Promise.all(off.map(([appid, { items }]) => getDealView(appid, items)));
        if (cancelled) return;
        const views = [...wished, ...kept].filter((view): view is DealView => Boolean(view && view.appid > 0 && !view.inLibrary));
        const sorted = scoreDealsTogether(views)
          .sort((a, b) => b.dealScore - a.dealScore)
          .filter((view, index) => index < MAX_DEALS || takenOff.current.has(view.appid));
        setDeals(sorted);
        setWithoutSteamNumber(wished.filter((view) => view.appid <= 0).length);
      } catch (err) {
        if (!cancelled) {
          const message =
            err instanceof Error ? err.message : typeof err === "string" ? err : "Failed to load deals.";
          setError(message);
          setDeals([]);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };
    void loadDeals();
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  const handleWishlistToggle = useCallback(
    async (deal: DealView) => {
      const appid = deal.appid;
      if (!appid || appid <= 0) {
        setError("Cannot add this entry to the wishlist (missing Steam app id).");
        return;
      }
      if (pendingWishlistAppIds.has(appid)) return;
      setPendingWishlistAppIds((prev) => {
        const next = new Set(prev);
        next.add(appid);
        return next;
      });
      try {
        if (manualWishlistAppIds.has(appid)) {
          const region = await getSteamRegion();
          const items = await removeWishlistItem(appid, WISHLIST_SOURCE_USER);
          const seen = lastSeen.current.get(appid);
          if (items.length) takenOff.current.set(appid, { region, items });
          else if (seen && !takenOff.current.has(appid)) takenOff.current.set(appid, { ...seen, removedElsewhere: true });
        } else {
          const seen = lastSeen.current.get(appid);
          const held = takenOff.current.get(appid) ?? (seen && { ...seen, removedElsewhere: true });
          if (held) await putBack(held);
          else await addWishlistItem({ appid, title: deal.title });
          takenOff.current.delete(appid);
        }
        const saved = (await readOwnWishes(appid)).get(appid);
        if (saved) lastSeen.current.set(appid, saved);
        const view = await getDealView(appid, takenOff.current.get(appid)?.items);
        if (view) {
          setDeals((shown) => scoreDealsTogether(shown.map((other) => (other.appid === appid ? view : other))));
        }
      } catch (err) {
        const message =
          err instanceof Error ? err.message : typeof err === "string" ? err : "Wishlist update failed.";
        setError(message);
      } finally {
        // First the label, then the button. A quick second press would otherwise do the same again.
        await refreshWishlist();
        setPendingWishlistAppIds((prev) => {
          const next = new Set(prev);
          next.delete(appid);
          return next;
        });
      }
    },
    [manualWishlistAppIds, pendingWishlistAppIds, refreshWishlist],
  );

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-zinc-900">Deals</h1>
          <p className="text-sm text-zinc-500">
            The games on your wishlist that are not in your library, best deals first. Open one on Steam, or take it
            off your wishlist here.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="btn-ghost h-8 rounded-full px-4 text-xs font-semibold"
            onClick={() => setRefreshToken((token) => token + 1)}
            disabled={loading}
          >
            Refresh deals
          </button>
        </div>
      </header>

      {loading ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="space-y-3 rounded-3xl border border-zinc-100 bg-white p-4 shadow-sm">
              <div className="h-5 w-1/2 animate-pulse rounded bg-zinc-200" />
              <div className="h-4 w-2/3 animate-pulse rounded bg-zinc-200" />
              <div className="h-4 w-full animate-pulse rounded bg-zinc-200" />
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="rounded-3xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700 shadow-sm">
          {error}
        </div>
      ) : deals.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-zinc-200 bg-white p-6 text-center text-sm text-zinc-500 shadow-sm">
          {withoutSteamNumber > 0
            ? `No deals yet. ${withoutSteamNumber === 1 ? "1 game" : `${withoutSteamNumber} games`} on your wishlist can't be listed here, because this page needs a game's Steam number to know its price.`
            : "No deals yet. This page shows the games on your wishlist that are not in your library. Add some in Explore, or import your Steam wishlist."}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {deals.map((deal) => {
            const manualWishlisted = deal.appid != null && manualWishlistAppIds.has(deal.appid);
            const anyWishlisted = deal.appid != null && allWishlistAppIds.has(deal.appid);
            const pending = deal.appid != null && pendingWishlistAppIds.has(deal.appid);
            const wishlistLabel = pending
              ? "Saving..."
              : manualWishlisted
                ? "Wishlisted"
                : anyWishlisted
                  ? "On Steam"
                  : "Wishlist";
            const buttonDisabled =
              deal.appid == null || deal.appid <= 0 || pending || (!manualWishlisted && anyWishlisted);
            const priceLabel = formatPriceFromMinor(deal.currency ?? null, deal.priceFinal ?? null) ?? "—";
            const valueLabel =
              deal.valuePerHour != null && deal.currency
                ? formatMoney(deal.valuePerHour, deal.currency)
                : "—";
            const discountLabel = deal.discountPercent != null ? `-${deal.discountPercent}%` : null;
            const storeUrl = deal.appid ? `https://store.steampowered.com/app/${deal.appid}/` : null;
            return (
              <article
                key={`${deal.appid}-${deal.identityId ?? "na"}`}
                className="flex h-full flex-col gap-4 rounded-3xl border border-zinc-100 bg-white p-5 shadow-sm"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h2 className="text-lg font-semibold text-zinc-900 line-clamp-2">{deal.title}</h2>
                    <div className="flex flex-wrap gap-2 text-xs text-zinc-500">
                      <span
                        className={clsx(
                          "rounded-full border px-2 py-0.5 font-semibold",
                          deal.inLibrary ? "border-emerald-200 bg-emerald-50 text-emerald-600" : "border-zinc-200 bg-zinc-100",
                        )}
                      >
                        {deal.inLibrary ? "In library" : "Not owned"}
                      </span>
                      {deal.wishlist ? (
                        <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-600">
                          Steam wishlist
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-2">
                    {discountLabel ? (
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-600">
                        {discountLabel}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className={clsx(
                        "rounded-full px-3 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500",
                        manualWishlisted
                          ? "bg-emerald-600 text-white"
                          : !manualWishlisted && anyWishlisted
                            ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                            : "border border-zinc-200 bg-white text-zinc-600 hover:border-emerald-200 hover:text-emerald-600",
                        pending ? "opacity-60" : "",
                      )}
                      disabled={buttonDisabled}
                      onClick={() => {
                        if (buttonDisabled) return;
                        void handleWishlistToggle(deal);
                      }}
                    >
                      {wishlistLabel}
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4 text-sm text-zinc-600">
                  <div>
                    <p className="text-xs uppercase tracking-wide text-zinc-500">Current price</p>
                    <p className="font-semibold text-zinc-900">{priceLabel}</p>
                  </div>
                  <div>
                    <p className="text-xs uppercase tracking-wide text-zinc-500">Value / hour</p>
                    <p className="font-semibold text-zinc-900">{valueLabel}</p>
                  </div>
                  <div>
                    <p className="text-xs uppercase tracking-wide text-zinc-500">Sale ends</p>
                    <p className="font-semibold text-zinc-900">{formatSaleEnds(deal.saleEndISO)}</p>
                  </div>
                  <div>
                    <p className="text-xs uppercase tracking-wide text-zinc-500">Critic score</p>
                    <p className="font-semibold text-zinc-900">{deal.criticScore ?? "—"}</p>
                  </div>
                </div>
                <div className="flex items-center justify-between text-xs text-zinc-500">
                  <span>Deal score {deal.dealScore.toFixed(1)}</span>
                  {storeUrl ? (
                    <a
                      href={storeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold text-emerald-600 hover:underline"
                    >
                      Open on Steam
                    </a>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
