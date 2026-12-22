import { normalizeCurrencyCode } from "@tracker/core";

/** Shown with their short sign everywhere. "$" stays with the browser, which tells US from other dollars. */
const SHORT_SIGNS = new Set(["EUR", "GBP", "JPY", "TRY"]);

/** Offered in pickers. Any other ISO 4217 code still displays correctly. */
const PICKER_CODES = [
  "USD", "EUR", "GBP", "TRY", "AUD", "BRL", "CAD", "CHF", "CNY", "CZK", "DKK", "HUF", "INR",
  "JPY", "KRW", "MXN", "NOK", "NZD", "PLN", "RON", "SEK", "UAH", "ZAR",
];

/** A price for display, such as "€15" or "₺299.90". Without a currency it says so and never guesses one. */
export function formatMoney(amount: number, currency?: string | null): string {
  const digits = { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 };
  const code = normalizeCurrencyCode(currency);
  if (!code) return `${amount.toLocaleString(undefined, digits)} (no currency)`;
  const currencyDisplay = SHORT_SIGNS.has(code) ? "narrowSymbol" : "symbol";
  return new Intl.NumberFormat(undefined, { style: "currency", currency: code, currencyDisplay, ...digits }).format(amount);
}

/** What the person paid for a game. Nothing paid reads "Free", with or without a currency. */
export function formatPaid(amount: number, currency?: string | null): string {
  return amount === 0 ? "Free" : formatMoney(amount, currency);
}

export function formatPriceFromMinor(currency: string | null, amountMinor: number | null): string | null {
  if (!currency || amountMinor == null) return null;
  return formatMoney(amountMinor / 100, currency);
}

export function currencyName(code: string): string {
  const name = new Intl.DisplayNames(undefined, { type: "currency" }).of(code);
  return name && name !== code ? `${name} (${code})` : code;
}

/** Picker choices, including `current` when it is not one of the usual codes. */
export function currencyOptions(current?: string | null): Array<{ code: string; label: string }> {
  const codes = current && !PICKER_CODES.includes(current) ? [current, ...PICKER_CODES] : PICKER_CODES;
  return codes.map((code) => ({ code, label: currencyName(code) }));
}
