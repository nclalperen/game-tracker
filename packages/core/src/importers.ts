import { parseCSV } from "./csv";
import type { LibraryItem, Identity, Platform, Status } from "./types";
import { nanoid } from "./uid";
import {
  currencyInPrice,
  normalizeCurrencyCode,
  normalizePlatform,
  normalizeStatus,
  parseAmount,
  parseHours,
} from "./normalize";

export type IncomingRow = Record<string, string>;
export type FieldMap = {
  title?: string;
  platform?: string;
  status?: string;
  memberId?: string;
  accountId?: string;
  price?: string;
  currencyCode?: string;
  playedHours?: string;
  acquiredAt?: string;
  ocScore?: string;
  ttbMedianMainH?: string;
  services?: string;
};

export function readCSV(text: string) {
  return parseCSV(text);
}

/**
 * Take the title from a cell that may also hold a link ("Hades: https://...") or
 * notes after a "|". Colons inside a title and hyphens anywhere are part of it.
 */
export function extractTitle(s: string): string {
  const withoutEnd = (text: string) => text.replace(/[\s:|]+$/, "").trim();
  const text = (s ?? "").trim();
  const urlAt = text.search(/https?:\/\//i);
  // Only a dash that stands alone before the link separates the two.
  const beforeUrl = urlAt > 0 ? withoutEnd(text.slice(0, urlAt).replace(/\s+[\u2013\u2014-]+\s*$/, "")) : "";
  const source = beforeUrl || text.replace(/https?:\/\/\S+/gi, "").trim();
  return withoutEnd(source.split("|")[0]) || source;
}

export function detectAccountFromText(
  s?: string
): { label: string; platform: Platform } | undefined {
  if (!s) return;
  const t = s.toLowerCase();
  if (t.includes("store.steampowered.com") || t.includes("steam://")) {
    return { label: "Steam", platform: "PC" };
  }
  return undefined;
}

/** Pull appid from any string field containing a Steam store link */
function extractSteamAppIdFromRow(row: Record<string, unknown>): number | undefined {
  const re = /store\.steampowered\.com\/app\/(\d+)/i;
  for (const v of Object.values(row)) {
    if (typeof v === "string") {
      const m = v.match(re);
      if (m) return Number(m[1]);
    }
  }
  return undefined;
}

/** The currency of a row's price. One written next to the amount counts before the currency column. */
export function readPriceCurrency(row: IncomingRow, map: FieldMap): string | null {
  return (
    currencyInPrice(map.price && row[map.price]) ??
    normalizeCurrencyCode(map.currencyCode && row[map.currencyCode])
  );
}

/**
 * Turn rows into games. `skipped` counts the rows without a title. In a plain list,
 * `withoutLink` holds the ids of the library rows whose line had no link, as those
 * may be headings.
 */
export function rowsToEntities(rows: IncomingRow[], map: FieldMap, isList = false) {
  const identities: Identity[] = [];
  const library: LibraryItem[] = [];
  const withoutLink: string[] = [];
  let skipped = 0;
  const idByKey = new Map<string, string>();
  const identityById = new Map<string, Identity>(); // keep reference to update existing
  // JSON files can hold numbers, so every cell is read as text.
  const cell = (row: IncomingRow, column?: string) => (column ? String(row[column] ?? "").trim() : "");

  for (const r of rows) {
    const raw = cell(r, map.title);
    // Only the app's own export has this column. Its titles are complete, "|" included.
    const title = map.title === "title" && r.identityId ? raw : extractTitle(raw);
    if (!title) {
      skipped++;
      continue;
    }

    // Platform
    const platform =
      normalizePlatform(cell(r, map.platform)) ?? "PC";

    // Identity key (title+platform)
    const key = `${title.toLowerCase()}__${platform}`;
    let identityId = idByKey.get(key);

    // Try to extract Steam appid from this row
    const appid = extractSteamAppIdFromRow(r);

    if (!identityId) {
      identityId = `id-${nanoid()}`;
      const identity: Identity = {
        id: identityId,
        title,
        platform,
        ...(typeof appid === "number" ? { appid } : {}),
      };
      identities.push(identity);
      identityById.set(identityId, identity);
      idByKey.set(key, identityId);
    } else {
      // If the identity already exists and we found an appid, fill it if missing
      const existing = identityById.get(identityId);
      if (existing && typeof appid === "number" && existing.appid == null) {
        existing.appid = appid;
      }
    }

    // Status / member
    const status: Status =
      normalizeStatus(cell(r, map.status)) ?? "Backlog";
    const memberId = cell(r, map.memberId) || "everyone";

    // Account
    let accountIdText = cell(r, map.accountId);
    if (!accountIdText) {
      const acc = detectAccountFromText(raw);
      if (acc) accountIdText = acc.label;
    }

    // Numbers & misc
    const price = parseAmount(cell(r, map.price));
    const playedHours = parseHours(cell(r, map.playedHours));
    const services = cell(r, map.services)
      .split(/[,;]/)
      .map((service) => service.trim())
      .filter(Boolean);

    // Library item
    const id = nanoid();
    if (isList && !/https?:\/\//i.test(raw)) withoutLink.push(id);
    library.push({
      id,
      identityId,
      accountId: accountIdText || undefined,
      memberId,
      status,
      price,
      currencyCode: price != null ? readPriceCurrency(r, map) ?? undefined : undefined,
      acquiredAt: cell(r, map.acquiredAt) || undefined,
      services: services.length ? services : undefined,
      ocScore: parseAmount(cell(r, map.ocScore)),
      ttbMedianMainH: parseHours(cell(r, map.ttbMedianMainH)),
      playtimeForeverMin: playedHours != null ? Math.round(playedHours * 60) : undefined,
    });
  }

  return { identities, library, skipped, withoutLink };
}

