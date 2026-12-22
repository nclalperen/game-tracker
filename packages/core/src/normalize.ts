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

/** Offered in pickers; any other ISO 4217 code still displays correctly. Only these are read in small letters by an import. */
export const USUAL_CURRENCIES = [
  "USD", "EUR", "GBP", "TRY", "AUD", "BRL", "CAD", "CHF", "CNY", "CZK", "DKK", "HUF", "INR",
  "JPY", "KRW", "MXN", "NOK", "NZD", "PLN", "RON", "SEK", "UAH", "ZAR",
];

/** Mapped one by one: dropping every accent would also read the struck-through "D̶o̶n̶e̶". */
const PLAIN_LETTERS: Record<string, string> = { ı: "i", ğ: "g", ş: "s", ç: "c", ö: "o", ü: "u", â: "a", "’": "'" };

/**
 * What may differ between a cell and a word of the tables below: capitals, Turkish letters,
 * the number of spaces, and "-" or "_" between two letters. Any other character stays, so
 * that a cell with anything beside the word doesn't match.
 */
const fold = (text: string): string =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/i\u0307/g, "i") // "İ" in small letters
    .replace(/[ığşçöüâ’]/g, (letter) => PLAIN_LETTERS[letter])
    .replace(/(?<=\p{L})[-_](?=\p{L})/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

const byWord = <T extends string>(words: Record<T, string>): Map<string, T> =>
  new Map(
    (Object.entries(words) as Array<[T, string]>).flatMap(([meaning, list]) =>
      list.split(", ").map((word) => [fold(word), meaning] as const),
    ),
  );

/** A dash of any length or "n/a" stands for an empty cell. */
export function isNoValue(text: string): boolean {
  return /^(?:[-\u2010-\u2015\u2212]+|n\/a)$/i.test(text.trim());
}

/** Only what stands for one currency. "Ft" is not here, as "ft" is a length. */
const CURRENCY_WORDS = byWord({
  EUR: "€, euro, euros",
  TRY: "₺, TL, lira, Turkish lira, Türk lirası",
  GBP: "£, pound, pounds, pound sterling, sterling",
  USD: "US$, US $, US dollar, US dollars",
  CAD: "C$, CA$, CDN$",
  AUD: "A$, AU$",
  NZD: "NZ$",
  BRL: "R$",
  MXN: "MX$",
  PLN: "zł, zl, zloty, złoty",
  CZK: "Kč",
  JPY: "yen",
  CNY: "yuan, RMB",
  INR: "₹",
  RUB: "₽",
  UAH: "₴",
  KRW: "₩",
});

/** Signs and words that several currencies share. They don't tell which one is meant. */
const SHARED_WORDS = byWord({
  $: "$",
  "¥": "¥",
  Dollar: "dollar, dollars",
  Peso: "peso, pesos",
  Kron: "kr",
  Rupee: "Rs",
  Leu: "lei",
  Won: "won",
  Real: "real, reais",
});

const currencyNames = new Intl.DisplayNames("en", { type: "currency", fallback: "none" });
/** The codes in use today, without old ones such as "DEM" and "XXX", which means "no currency". */
const REAL_CODES = new Set((Intl as unknown as { supportedValuesOf(key: "currency"): string[] }).supportedValuesOf("currency"));

/** A currency, or a sign or word that several share. */
type CurrencyMark = { code: string; shared?: undefined } | { code?: undefined; shared: string };

const signs = new Map<string, string | undefined>();

/** The short sign of a currency, "$" for USD and CAD. Kept, as making a formatter for every row is slow. */
function shortSign(code: string): string | undefined {
  if (!signs.has(code)) {
    const parts = new Intl.NumberFormat("en", { style: "currency", currency: code, currencyDisplay: "narrowSymbol" }).formatToParts(0);
    signs.set(code, parts.find(({ type }) => type === "currency")?.value);
  }
  return signs.get(code);
}

/** Whether a sign or word that several currencies share can stand for this one: "$" and "dollars" for CAD. */
function canMean(shared: string, code: string): boolean {
  if (shared === "$" || shared === "¥") return shortSign(code) === shared;
  // Accents aside, as in "Icelandic Króna".
  return (currencyNames.of(code) ?? "").normalize("NFD").replace(/\p{M}/gu, "").includes(shared);
}

/** What two marks mean together, or null if they contradict each other. */
function agree(a: CurrencyMark, b: CurrencyMark): CurrencyMark | null {
  if (a.code && b.code) return a.code === b.code ? a : null;
  if (a.code) return canMean(b.shared!, a.code) ? a : null;
  if (b.code) return agree(b, a);
  if (a.shared === b.shared) return a;
  const other = a.shared === "$" ? b : b.shared === "$" ? a : null;
  return other?.shared === "Dollar" || other?.shared === "Peso" ? other : null;
}

const withoutBrackets = (text: string) => text.trim().replace(/^\(([^()]*)\)$|^\[([^\][]*)\]$/, "$1$2").trim();

/** A text that is one entry of the tables, or a code. "kr." is "kr". */
function readOneMark(text: string): CurrencyMark | null {
  const word = withoutLastDot(text);
  const code = word === "Ft" ? "HUF" : CURRENCY_WORDS.get(fold(word));
  if (code) return { code };
  const capitals = word.toUpperCase();
  if (USUAL_CURRENCIES.includes(capitals) || REAL_CODES.has(word)) return { code: capitals };
  const shared = SHARED_WORDS.get(fold(word));
  return shared ? { shared } : null;
}

/** A text that is one currency mark, or two that agree: "EUR (€)", "$ CAD". */
function readMark(text: string): CurrencyMark | null {
  const whole = readOneMark(withoutBrackets(text));
  if (whole) return whole;
  const two = text.trim().match(/^(\S+) ?\((\S+)\)$/) ?? text.trim().match(/^(\S+) (\S+)$/);
  const [a, b] = two ? [readOneMark(two[1]), readOneMark(two[2])] : [];
  return a && b ? agree(a, b) : null;
}

/** The currency that a whole cell stands for: "Euro", "US $", "EUR (€)" or "$ CAD". Null when it says anything else. */
export function readCurrency(value: unknown): string | null {
  return readMark(String(value ?? ""))?.code ?? null;
}

const withoutLastDot = (word: string) => word.replace(/(?<=\p{L})\.$/u, "");

/**
 * What tells one currency word of a file from another: "kr", "KR" and "kr." are one. Capitals count
 * where the app reads the two differently, as "TOP" is a currency and "top" is not.
 * @param code What the app reads there, if it reads anything.
 */
export function currencyWordKey(word: string, code: string | null | undefined): string {
  const folded = fold(withoutLastDot(word));
  return (readMark(folded)?.code ?? null) === (code ?? null) ? folded : `${folded} = ${code ?? ""}`;
}

/** What tells one status word of a file from another: "On hold", "on_hold" and "ON  HOLD" are one. */
export const statusWordKey = (word: string): string => fold(word);

/** Whether what `readPrice` gave as `sign` can stand for this currency. */
export function isSignOf(sign: string, code: string): boolean {
  const mark = readMark(sign);
  return mark != null && agree(mark, { code }) != null;
}

/**
 * Thousands in groups of three with one separator, and one, two, or four and more decimals.
 * An amount that begins with its separator doesn't follow a letter: "Eur.5" is 5.
 */
const AMOUNT = [
  String.raw`[1-9]\d{0,2}(?<gap>[ .,'’\u00a0\u202f])\d{3}(?:\k<gap>\d{3})*(?:(?!\k<gap>)[.,]\d{1,2})?`,
  String.raw`\d+(?:[.,](?:\d{1,2}|\d{4,}))?`,
  String.raw`0[.,]\d{3}`,
  String.raw`(?<![\p{L}.,])[.,]\d{1,2}`,
].join("|");
/** One amount and what stands around it. "12.-", "12,-" and "5." are whole amounts. */
const PRICE = new RegExp(
  String.raw`^(?<before>[^\d.,]*?(?:\p{L}\.)?)\s*(?<amount>${AMOUNT})(?:[.,]\s?[-–—]{1,2}|[.,](?=\s|$))?\s*(?<after>\D*)$`,
  "u",
);

const FREE_WORDS = new Set(["free", "free to play", "F2P", "gift", "gifted", "ücretsiz", "bedava", "hediye"].map(fold));

export type PriceRead = {
  amount: number;
  /** The currency at the amount, if it is clear. */
  currency?: string;
  /** A sign or word at the amount that several currencies share, such as "$" or "kr". */
  sign?: string;
  /** The currency or sign as it stands at the amount, whether or not it is clear. */
  written?: string;
  /** The price is a word such as "free" or "gift", which needs no currency. */
  isFree?: boolean;
};

/**
 * Read the price paid from a whole cell: an amount with at most a currency before and behind it,
 * or a word such as "free". Undefined for anything else, as "20 (EUR, Steam)", "€20 -50%" and
 * "gift (paid half)" say more than a price.
 */
export function readPrice(value: unknown): PriceRead | undefined {
  const text = String(value ?? "").trim();
  if (FREE_WORDS.has(fold(text))) return { amount: 0, isFree: true };
  const { before, amount: digits, after } = text.match(PRICE)?.groups ?? {};
  const amount = digits ? parseAmount(digits) : undefined;
  if (amount == null) return undefined;

  const beside = [before, after].map((part) => part.trim()).filter(Boolean);
  if (!beside.length) return { amount };
  const [first, second] = beside.map(readMark);
  const mark = first && second !== null ? (second ? agree(first, second) : first) : null;
  if (!mark) return undefined;
  const written = beside.map((part) => withoutBrackets(part).replace(/\.$/, "")).join(" ");
  return mark.code ? { amount, currency: mark.code, written } : { amount, sign: written, written };
}

/** The currency written next to an amount, as in "€12.50", "20 TL" or "USD 5". Null when there is none, or it isn't clear. */
export function currencyInPrice(value: unknown): string | null {
  return readPrice(value)?.currency ?? null;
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

export const MAX_CRITIC_SCORE = 100;

/** The critic score that a source's number stands for, from 1 to 100, or null. A source that says 0 or less has none. */
export function criticScoreOf(value: number | null | undefined): number | null {
  const score = Math.round(value ?? 0);
  return score >= 1 && score <= MAX_CRITIC_SCORE ? score : null;
}

/** The hours that a source's number stands for, or null. A source that says 0 or less knows no play time. */
export function playTimeOf(hours: number | null | undefined): number | null {
  return hours != null && hours > 0 && Number.isFinite(hours) ? hours : null;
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

const STATUS_WORDS = byWord<Status>({
  Backlog:
    "backlog, backlogged, unplayed, not played, not yet played, never played, haven't played, not started, " +
    "not yet started, unstarted, untouched, to play, to be played, want to play, plan to play, planned, play later, " +
    "play next, up next, queued, to do, todo, " +
    "oynanmadı, oynamadım, oynanacak, oynayacağım, başlanmadı, başlamadım",
  Playing:
    "playing, currently playing, now playing, still playing, replaying, in progress, ongoing, started, " +
    "oynanıyor, oynuyorum, devam ediyor",
  Beaten:
    "beaten, beat, finished, finished playing, completed, complete, done, done playing, cleared, 100%, " +
    "mastered, platinum, platinumed, bitti, bitirdim, bitirildi, tamamlandı, tamamladım",
  Abandoned:
    "abandoned, dropped, gave up, quit, stopped playing, DNF, did not finish, didn't finish, " +
    "bıraktım, bırakıldı, yarım bıraktım",
  Wishlist: "wishlist, wish list, wishlisted, want to buy, to buy, istek listesi, alınacak",
  Owned: "owned, own, library, purchased, bought, satın alındı, satın aldım, aldım",
});

/**
 * Read a status. The whole cell has to be a word of the table. "Completed 40%", "Playing soon" or
 * "Beaten?" doesn't say what its known word says, and nobody can list everything that may stand beside one.
 */
export function normalizeStatus(s?: string): Status | undefined {
  return STATUS_WORDS.get(fold(s ?? ""));
}
