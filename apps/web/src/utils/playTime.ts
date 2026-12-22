import type { Identity } from "@tracker/core";
import { db } from "@/db";

/**
 * The hours to beat the person gave: typed in the app, or read from their
 * spreadsheet, which leaves no source. Null when a lookup found them or there
 * are none. Lookups must not replace these.
 */
export async function getOwnPlayTime(identity: Identity): Promise<number | null> {
  if (identity.ttbSource && identity.ttbSource !== "manual") return null;
  if (identity.ttbMedianMainH != null) return identity.ttbMedianMainH;
  const entries = await db.library.where("identityId").equals(identity.id).toArray();
  return entries.find((entry) => entry.ttbMedianMainH != null)?.ttbMedianMainH ?? null;
}
