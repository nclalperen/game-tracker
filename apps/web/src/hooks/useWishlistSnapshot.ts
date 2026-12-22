import { useCallback, useEffect, useRef, useState } from "react";
import Dexie, { type ObservabilitySet } from "dexie";
import { db, getWishlistItems, WISHLIST_SOURCE_STEAM, type WishlistItem } from "@/db";

export type WishlistSnapshot = {
  manual: Set<number>;
  all: Set<number>;
  refresh: () => Promise<void>;
};

/** After a read that failed, the next one waits this long. */
const RETRY_MS = 2000;

/** Whether Dexie tells of a change to the wishlist, made in this tab or in another one. */
const isAboutWishlist = (parts: ObservabilitySet) =>
  "all" in parts || Object.keys(parts).some((part) => part.startsWith(`idb://${db.name}/${db.wishlists.name}/`));

/** Which games are on the wishlist. It follows every change by itself, also one made in another tab. */
export function useWishlistSnapshot(onError?: (message: string) => void): WishlistSnapshot {
  const [games, setGames] = useState(() => ({ manual: new Set<number>(), all: new Set<number>() }));

  // Callers pass a new function at every drawing. That must not start another read.
  const tell = useRef(onError);
  useEffect(() => {
    tell.current = onError;
  });

  // Reads can overlap. The one that started last knows best.
  const started = useRef(0);
  const shown = useRef(0);

  /** Reads and shows the wishlist, or says why it can't be read. */
  const read = useCallback(async () => {
    const turn = ++started.current;
    let rows: WishlistItem[];
    try {
      rows = await getWishlistItems();
    } catch (err) {
      if (turn > shown.current) {
        tell.current?.(err instanceof Error ? err.message : typeof err === "string" ? err : "Failed to load wishlist.");
      }
      return false;
    }
    if (turn > shown.current) {
      shown.current = turn;
      setGames({
        manual: new Set(rows.filter((row) => row.source !== WISHLIST_SOURCE_STEAM).map((row) => row.appid)),
        all: new Set(rows.map((row) => row.appid)),
      });
    }
    return true;
  }, []);

  // A read that knows the last change made in this tab, for `refresh` to wait for. Unset if there is none.
  const upToDate = useRef<Promise<boolean>>();

  useEffect(() => {
    let left = false;
    let retry: number | undefined;
    const follow = () => {
      const reading = read();
      void reading.then((worked) => {
        window.clearTimeout(retry);
        if (!worked && !left) retry = window.setTimeout(follow, RETRY_MS);
      });
      return reading;
    };

    let running: Promise<boolean> | undefined;
    const onChange = (parts: ObservabilitySet) => {
      if (!isAboutWishlist(parts)) return;
      // Dexie calls this while the change's transaction is still the current one. The read must not join it.
      const reading = Dexie.ignoreTransaction(follow);
      upToDate.current = running = reading;
      void reading.then(() => {
        if (running === reading) running = undefined;
      });
    };
    // Every press ends with this event, also one that found nothing to change. If it did change something, Dexie has
    // just started a read or will at the end of the transaction. Any older read may have missed another tab's change.
    const onPress = () => {
      upToDate.current = running;
    };

    Dexie.on("storagemutated", onChange);
    window.addEventListener("gt:wishlist-updated", onPress);
    void follow();
    return () => {
      left = true;
      window.clearTimeout(retry);
      Dexie.on.storagemutated.unsubscribe(onChange);
      window.removeEventListener("gt:wishlist-updated", onPress);
    };
  }, [read]);

  const refresh = useCallback(async () => {
    const reading = upToDate.current ?? read();
    upToDate.current = undefined;
    await reading;
  }, [read]);

  return { ...games, refresh };
}
