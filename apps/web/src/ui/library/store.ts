import type { RawgGameCache } from "@/db";
import type { Row } from "./rows";

export type StoreId = "steam" | "epic" | "ea" | "ubisoft" | "gog" | "microsoft" | "battlenet";

export const STORE_NAMES: Record<StoreId, string> = {
  steam: "Steam",
  epic: "Epic Games",
  ea: "EA App",
  ubisoft: "Ubisoft Connect",
  gog: "GOG",
  microsoft: "Microsoft Store",
  battlenet: "Battle.net",
};

const PATTERNS: Array<[StoreId, RegExp]> = [
  ["steam", /steam/],
  ["epic", /epic|\begs\b/],
  ["gog", /\bgog\b/],
  ["ubisoft", /ubisoft|uplay|ubi connect/],
  ["battlenet", /battle\.?net|blizzard|bnet/],
  ["microsoft", /game pass|microsoft|windows store|xbox/],
  ["ea", /\bea\b|origin/],
];

function matchStore(text: string): StoreId | null {
  return PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

/** Where the entry was bought. Your own account says more than the list of shops that sell the game. */
export function inferStore(row: Pick<Row, "account" | "accountId" | "services" | "identity">, rawgStores?: RawgGameCache["stores"]): StoreId | null {
  const owned = [row.account?.label, row.accountId, ...(row.services ?? [])].filter(Boolean).join(" ").toLowerCase();
  return (
    matchStore(owned) ??
    (row.identity?.appid ? "steam" : null) ??
    matchStore((rawgStores ?? []).map((store) => store.name.toLowerCase()).join(" "))
  );
}
