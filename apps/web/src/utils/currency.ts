const SYMBOLS: Record<string, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  AUD: "A$",
  CAD: "C$",
  TRY: "TRY",
  JPY: "¥",
  BRL: "R$",
};

/** Offered in pickers. Any other ISO 4217 code still displays correctly. */
const PICKER_CODES = [
  "USD", "EUR", "GBP", "TRY", "AUD", "BRL", "CAD", "CHF", "CNY", "CZK", "DKK", "HUF", "INR",
  "JPY", "KRW", "MXN", "NOK", "NZD", "PLN", "RON", "SEK", "UAH", "ZAR",
];

export function formatCurrencySymbol(code?: string | null): string | null {
  if (!code) return null;
  const upper = code.toUpperCase();
  return SYMBOLS[upper] ?? upper;
}

/** Return the code in capitals if it looks like an ISO 4217 code, otherwise null. */
export function normalizeCurrencyCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/** Format an amount for display. Without a currency it shows the bare number, never a guess. */
export function formatMoney(amount?: number | null, currency?: string | null): string | null {
  if (amount == null || !Number.isFinite(amount)) return null;
  const digits = { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 };
  const code = normalizeCurrencyCode(currency);
  if (!code) return amount.toLocaleString(undefined, digits);
  return new Intl.NumberFormat(undefined, { style: "currency", currency: code, ...digits }).format(amount);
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
