import { useCallback, useEffect, useRef, useState } from "react";
import { liveQuery, type Subscription } from "dexie";
import { db, getWishlistItems, WISHLIST_SOURCE_STEAM, type WishlistItem } from "@/db";

export type WishlistSnapshot = {
  manual: Set<number>;
  all: Set<number>;
  refresh: () => Promise<void>;
};

/** After a read that failed, the next one waits this long. */
const RETRY_MS = 2000;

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
      // In a transaction of its own, Dexie reads what is saved and doesn't answer from its memory.
      rows = await db.transaction("r", db.wishlists, getWishlistItems);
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

  // The read after the latest change that Dexie noticed, until `refresh` has used it.
  const noticed = useRef<Promise<boolean>>();

  useEffect(() => {
    let subscription: Subscription | undefined;
    let retry: number | undefined;
    const follow = () => {
      subscription?.unsubscribe();
      subscription = liveQuery(async () => (noticed.current = read())).subscribe((worked) => {
        window.clearTimeout(retry);
        if (!worked) retry = window.setTimeout(follow, RETRY_MS);
      });
    };
    follow();
    return () => {
      window.clearTimeout(retry);
      subscription?.unsubscribe();
    };
  }, [read]);

  const refresh = useCallback(async () => {
    // Dexie notices a change of this tab before the one who made it goes on, so that read already knows it.
    const latest = noticed.current ?? read();
    noticed.current = undefined;
    await latest;
  }, [read]);

  return { ...games, refresh };
}