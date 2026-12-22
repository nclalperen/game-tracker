import type { Platform, Status } from "./types";
export { normalizeTitle } from "./data/normalizeTitle";
export { canonicalPlatform } from "./data/platforms";

export function pricePerHour(price?: number, ttbMedianMainH?: number): number | null {
  if (price == null || ttbMedianMainH == null) return null;
  if (price <= 0) return null;
  if (ttbMedianMainH <= 0) return null;
  // Keep cents: whole units would turn $5 for 20 hours into 0.
  return Math.round((price / ttbMedianMainH) * 100) / 100;
}

/** Only signs that stand for one currency. "$" and "\u00a5" are used by several, so they are not guessed. */
const CURRENCY_SIGNS = new Map([["TL", "TRY"], ["\u20ba", "TRY"], ["\u20ac", "EUR"], ["\u00a3", "GBP"]]);

/** Return an ISO 4217 code in capitals for a code or an unmistakable sign, otherwise null. */
export function normalizeCurrencyCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return CURRENCY_SIGNS.get(code) ?? (/^[A-Z]{3}$/.test(code) ? code : null);
}

const currencyNames = new Intl.DisplayNames("en", { type: "currency", fallback: "none" });

/** The currency written next to an amount, as in "\u20ac12.50", "20 TL" or "USD 5". Null when there is none, or more than one. */
export function currencyInPrice(value: unknown): string | null {
  const marks = String(value ?? "").match(/[\u20ba\u20ac\u00a3]|\p{L}+/gu) ?? [];
  const codes = marks
    .map(normalizeCurrencyCode)
    .filter((code): code is string => code != null && currencyNames.of(code) != null);
  return new Set(codes).size === 1 ? codes[0] : null;
}

/**
 * Read a number as people write it: "19,99", "$1,299.90" or "1.299,90 TL".
 * A lone separator followed by exactly three digits marks thousands.
 */
export function parseAmount(value: unknown): number | undefined {
  const text = String(value ?? "")
    .replace(/[\s'\u2019]/g, "")
    .replace(/^[a-z]+\./i, "");
  const digits = text.match(/^[^\d.,-]*([.,]?\d[\d.,]*)\D*$/)?.[1].replace(/[.,]+$/, "");
  if (!digits) return undefined;

  const separators = digits.match(/[.,]/g) ?? [];
  const last = separators[separators.length - 1];
  const lastAt = last ? digits.lastIndexOf(last) : -1;
  const appearsOnce = separators.filter((separator) => separator === last).length === 1;
  const marksThousands =
    separators.length === 1 && digits.length - lastAt === 4 && !/^0?[.,]/.test(digits);
  if (!last || !appearsOnce || marksThousands) return Number(digits.replace(/[.,]/g, ""));
  return Number(`${digits.slice(0, lastAt).replace(/[.,]/g, "")}.${digits.slice(lastAt + 1)}`);
}

/** Read a length of time in hours: "11", "11.5 hours", "11h 30m" or "11:30". */
export function parseHours(value: unknown): number | undefined {
  const text = String(value ?? "").trim();
  const clock = text.match(/^(\d+):([0-5]\d)$/);
  if (clock) return Number(clock[1]) + Number(clock[2]) / 60;
  const units = text.match(/^(?:([\d.,]+)\s*h[a-z]*)?\s*(?:(\d+)\s*m[a-z]*)?$/i);
  if (units && (units[1] || units[2])) return (parseAmount(units[1]) ?? 0) + Number(units[2] ?? 0) / 60;
  return parseAmount(text);
}

/** Drop trademark signs and colons, which game databases often leave out of names. */
export function cleanSearchTitle(title: string): string {
  return title
    .replace(/[\u2122\u00ae\u00a9:]|\((?:tm|r|c)\)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizePlatform(s?: string): Platform | undefined {
  if (!s) return;
  const t = s.trim().toLowerCase();
  if (/(pc|steam|epic|gog)/.test(t)) return "PC";
  if (/xbox/.test(t)) return "Xbox";
  if (/(ps|playstation)/.test(t)) return "PlayStation";
  if (/switch|nintendo/.test(t)) return "Switch";
  if (/android|mobile/.test(t)) return "Android";
}

export function normalizeStatus(s?: string): Status | undefined {
  if (!s) return;
  const t = s.trim().toLowerCase();
  if (/backlog/.test(t)) return "Backlog";
  if (/play(ing)?/.test(t)) return "Playing";
  if (/beat|clear|finished/.test(t)) return "Beaten";
  if (/abandon|drop/.test(t)) return "Abandoned";
  if (/wish/.test(t)) return "Wishlist";
  if (/own|library|purchased/.test(t)) return "Owned";
}
