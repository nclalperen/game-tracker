/**
 * A price for display, such as "₺299" or "$12.50".
 * An amount without a currency says nothing, so it asks for one instead of guessing.
 */
export function formatMoney(amount: number, currency?: string | null): string {
  if (!currency) return "Set currency";
  const code = currency.toUpperCase();
  const digits = Number.isInteger(amount) ? 0 : 2;
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: code,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(amount);
  } catch {
    return `${code} ${amount.toFixed(digits)}`;
  }
}
