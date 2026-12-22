import { parseCSV } from "./csv";
import type { LibraryItem, Identity, Platform, Status } from "./types";
import { nanoid } from "./uid";
import {
  currencyInPrice,
  currencyWordKey,
  isNoValue,
  isSignOf,
  MAX_CRITIC_SCORE,
  normalizePlatform,
  normalizeStatus,
  parseAmount,
  parseHours,
  readCurrency,
  readPrice,
  statusWordKey,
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

/** The first Steam store link in any column of a row: its app id, and the column that holds it. */
export function findSteamLink(row: Record<string, unknown>): { appid: number; column: string } | undefined {
  const re = /store\.steampowered\.com\/app\/(\d+)/i;
  for (const [column, v] of Object.entries(row)) {
    if (typeof v === "string") {
      const m = v.match(re);
      if (m) return { appid: Number(m[1]), column };
    }
  }
  return undefined;
}

/** The currency of a row's price. One written next to the amount counts before the currency column. */
export function readPriceCurrency(row: IncomingRow, map: FieldMap): string | null {
  return (
    currencyInPrice(map.price && row[map.price]) ??
    readCurrency(map.currencyCode && row[map.currencyCode])
  );
}

/** A value of the file that means nothing to the app, or a score that can't be true, in the first spelling, and the number of rows that have it. */
export type NotUnderstood = {
  field: "status" | "platform" | "price" | "currencyCode" | "playedHours" | "ocScore";
  value: string;
  count: number;
  /** For a currency written next to an amount: the first such price in full, as in "5 kr". */
  example?: string;
  /** For a currency written next to an amount: what the currency column says, which counts instead. */
  takenAs?: string;
  /** The library rows that have it. */
  rowIds: string[];
};

/** What a word of the file can be set to besides a status or a currency code. */
export const NOT_SURE = "not sure";
export const NO_CURRENCY = "no currency";

/** A status or currency word of the file, and the rows that have it, free games too. Every price counts at one word only. */
export type FileWord = {
  /** The same for each spelling that is one word, in every file. */
  key: string;
  field: "status" | "currencyCode";
  /** The first spelling. */
  word: string;
  /** For a currency written next to an amount: the first such price in full, as in "5 kr". */
  example?: string;
  /** The status or currency code that the app reads, or `NOT_SURE`. */
  reads: string;
  /** The library rows that have it. */
  rowIds: string[];
  /** For a currency written next to an amount: what the currency column says there, by row. It counts at `NOT_SURE`. */
  inColumn: ReadonlyMap<string, string>;
};

/** What the picks change: the rows, and which of them have no status that counts. */
export type PickedRows = { library: LibraryItem[]; statusUnknown: ReadonlySet<string> };

/**
 * The rows as they would be if the picked words stood in the file. `picks` goes by the key of a word;
 * a word without a pick stays as the app reads it. Nothing that is passed in is changed.
 * @param priceCurrency What a price without a currency of its own gets.
 */
export function applyPicks(
  rows: PickedRows,
  words: FileWord[],
  picks: ReadonlyMap<string, string>,
  priceCurrency: string | null,
): PickedRows {
  const changes = new Map<string, Partial<LibraryItem>>();
  const statusUnknown = new Set(rows.statusUnknown);
  for (const { key, field, reads, rowIds, inColumn } of words) {
    const pick = picks.get(key) ?? reads;
    if (pick === reads) continue;
    for (const id of rowIds) {
      if (field === "status") {
        if (pick === NOT_SURE) statusUnknown.add(id);
        else statusUnknown.delete(id);
        changes.set(id, { ...changes.get(id), status: pick === NOT_SURE ? "Backlog" : (pick as Status) });
      } else {
        const unsure = inColumn.get(id) ?? priceCurrency ?? undefined;
        const currencyCode = pick === NOT_SURE ? unsure : pick === NO_CURRENCY ? undefined : pick;
        changes.set(id, { ...changes.get(id), currencyCode });
      }
    }
  }
  if (!changes.size) return rows;
  return { library: rows.library.map((item) => ({ ...item, ...changes.get(item.id) })), statusUnknown };
}

/** A cell as it is shown to the user. JSON files can hold objects. */
function showCell(value: unknown): string {
  const text = String(value ?? "").trim();
  return typeof value === "object" && text.includes("[object ") ? JSON.stringify(value) : text;
}

/**
 * Turn rows into games. `skipped` counts the rows without a title, and `untitled` holds
 * their cells that are not empty. In a plain list, `withoutLink` holds the ids of the
 * library rows whose line had no link, as those may be headings. `notUnderstood` lists
 * the values that were passed over; those that differ only in capitals are one. `words`
 * holds each status and currency word: first those the app doesn't know, then the others,
 * and the most frequent first.
 */
export function rowsToEntities(rows: IncomingRow[], map: FieldMap, isList = false) {
  const identities: Identity[] = [];
  const library: LibraryItem[] = [];
  const withoutLink: string[] = [];
  const untitled: IncomingRow[] = [];
  const notUnderstood = new Map<string, NotUnderstood>();
  const addNotUnderstood = (
    rowId: string,
    field: NotUnderstood["field"],
    value: string,
    { example, takenAs }: Pick<NotUnderstood, "example" | "takenAs"> = {},
  ) => {
    if (!value) return;
    const key = `${field} ${value.toLowerCase()} ${takenAs ?? ""}`;
    const known = notUnderstood.get(key);
    if (known) {
      known.count++;
      known.rowIds.push(rowId);
      known.example ??= example;
    } else {
      notUnderstood.set(key, {
        field,
        value,
        count: 1,
        rowIds: [rowId],
        ...(example ? { example } : {}),
        ...(takenAs ? { takenAs } : {}),
      });
    }
  };
  const words = new Map<string, FileWord & { inColumn: Map<string, string> }>();
  /** Currency words that only free games have. Those need no currency, so there is nothing to ask. */
  const onlyFree = new Set<FileWord>();
  const addWord = (
    rowId: string,
    field: FileWord["field"],
    text: string,
    reads: string | null | undefined,
    { example, inColumn, isFree }: { example?: string; inColumn?: string | null; isFree?: boolean } = {},
  ) => {
    if (!text) return;
    const key = `${field} ${field === "status" ? statusWordKey(text) : currencyWordKey(text, reads)}`;
    let word = words.get(key);
    if (!word) {
      word = { key, field, word: text, reads: reads ?? NOT_SURE, rowIds: [], inColumn: new Map() };
      words.set(key, word);
      if (isFree) onlyFree.add(word);
    }
    if (!isFree) onlyFree.delete(word);
    word.rowIds.push(rowId);
    if (example) word.example ??= example;
    if (inColumn) word.inColumn.set(rowId, inColumn);
  };
  const identitiesByKey = new Map<string, Identity>();
  // JSON files can hold numbers, so every cell is read as text.
  const cell = (row: IncomingRow, column?: string) => (column ? String(row[column] ?? "").trim() : "");
  /** What a cell says, for the values that are not understood. */
  const shown = (row: IncomingRow, column?: string) => {
    const text = column ? showCell(row[column]) : "";
    return isNoValue(text) ? "" : text;
  };

  for (const r of rows) {
    const raw = cell(r, map.title);
    // Only the app's own export has this column. Its titles are complete, "|" included.
    const title = map.title === "title" && r.identityId ? raw : extractTitle(raw);
    if (!title) {
      untitled.push(Object.fromEntries(Object.keys(r).map((column) => [column, showCell(r[column])]).filter(([, text]) => text)));
      continue;
    }

    const id = nanoid();

    // Platform
    const knownPlatform = normalizePlatform(cell(r, map.platform));
    if (!knownPlatform) addNotUnderstood(id, "platform", shown(r, map.platform));
    const platform = knownPlatform ?? "PC";

    // Rows of one title and platform are a game, but not if only one has a Steam number
    // or the numbers differ. `mergeGames` decides which of those belong together.
    const appid = findSteamLink(r)?.appid;
    const key = `${title.toLowerCase()}__${platform}__${appid ?? ""}`;
    let identity = identitiesByKey.get(key);
    if (!identity) {
      identity = { id: `id-${nanoid()}`, title, platform, ...(appid != null ? { appid } : {}) };
      identities.push(identity);
      identitiesByKey.set(key, identity);
    }

    // Status / member
    const knownStatus = normalizeStatus(cell(r, map.status));
    if (!knownStatus) addNotUnderstood(id, "status", shown(r, map.status));
    addWord(id, "status", shown(r, map.status), knownStatus);
    const status: Status = knownStatus ?? "Backlog";
    const memberId = cell(r, map.memberId) || "everyone";

    // Account
    let accountIdText = cell(r, map.accountId);
    if (!accountIdText) {
      const acc = detectAccountFromText(raw);
      if (acc) accountIdText = acc.label;
    }

    // Numbers & misc
    const paid = readPrice(cell(r, map.price));
    if (!paid) addNotUnderstood(id, "price", shown(r, map.price));
    const currencyCode = paid ? readPriceCurrency(r, map) ?? undefined : undefined;
    // A free game needs no currency.
    if (paid && !paid.isFree) {
      const example = cell(r, map.price);
      const named = shown(r, map.currencyCode);
      if (!currencyCode) addNotUnderstood(id, "currencyCode", named || (paid.sign ?? ""), named ? {} : { example });
      // The currency column counts, but the price itself may say something else.
      else if (paid.sign && !isSignOf(paid.sign, currencyCode)) {
        addNotUnderstood(id, "currencyCode", paid.sign, { example, takenAs: currencyCode });
      }

      // The word that settles the currency, or else the one to ask about.
      const inColumn = readCurrency(cell(r, map.currencyCode));
      const columnSettles = inColumn ? !paid.sign || isSignOf(paid.sign, inColumn) : named || !paid.sign;
      if (paid.currency || !columnSettles) addWord(id, "currencyCode", paid.written ?? "", paid.currency, { example, inColumn });
      else addWord(id, "currencyCode", named, inColumn);
    } else if (paid) {
      addWord(id, "currencyCode", shown(r, map.currencyCode), currencyCode, { isFree: true });
    }
    const playedHours = parseHours(cell(r, map.playedHours));
    if (playedHours == null) addNotUnderstood(id, "playedHours", shown(r, map.playedHours));
    // `mergeGames` leaves such a score out.
    const ocScore = parseAmount(cell(r, map.ocScore));
    if (ocScore != null && ocScore > MAX_CRITIC_SCORE) addNotUnderstood(id, "ocScore", shown(r, map.ocScore));
    const services = cell(r, map.services)
      .split(/[,;]/)
      .map((service) => service.trim())
      .filter(Boolean);

    // Library item
    if (isList && !/https?:\/\//i.test(raw)) withoutLink.push(id);
    library.push({
      id,
      identityId: identity.id,
      accountId: accountIdText || undefined,
      memberId,
      status,
      price: paid?.amount,
      currencyCode,
      acquiredAt: cell(r, map.acquiredAt) || undefined,
      services: services.length ? services : undefined,
      ocScore,
      ttbMedianMainH: parseHours(cell(r, map.ttbMedianMainH)),
      playtimeForeverMin: playedHours != null ? Math.round(playedHours * 60) : undefined,
    });
  }

  const isKnown = ({ reads }: FileWord) => Number(reads !== NOT_SURE);
  return {
    identities,
    library,
    skipped: untitled.length,
    untitled,
    withoutLink,
    notUnderstood: [...notUnderstood.values()],
    words: [...words.values()]
      .filter((word) => !onlyFree.has(word))
      .sort((a, b) => isKnown(a) - isKnown(b) || b.rowIds.length - a.rowIds.length) as FileWord[],
  };
}

