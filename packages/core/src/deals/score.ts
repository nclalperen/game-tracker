export type DealInput = {
  discountPercent?: number | null;
  priceFinal?: number | null;
  valuePerHour?: number | null;
  /**
   * What an hour usually costs in the same currency, from
   * `typicalValuePerHour`. Without it, 3 units per hour counts as a good price
   * whatever the currency, which undersells currencies such as TRY.
   */
  typicalValuePerHour?: number | null;
  criticScore?: number | null;
  installed?: boolean;
  inLibrary?: boolean;
  wishlist?: boolean;
  saleEndsInDays?: number | null;
};

const DEFAULT_GOOD_VALUE_PER_HOUR = 3;

function positive(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function valueShare(valuePerHour?: number | null, typical?: number | null): number {
  const value = positive(valuePerHour);
  if (value == null) return 0;
  const reference = positive(typical);
  return reference != null
    ? Math.min(1, reference / value)
    : Math.min(1, 1 / Math.max(1, value / DEFAULT_GOOD_VALUE_PER_HOUR));
}

export function computeDealScore(d: DealInput): number {
  const weights = {
    discount: 0.45,
    valuePerHour: 0.2,
    critic: 0.15,
    wishlist: 0.1,
    installed: 0.05,
    urgency: 0.05,
  };

  const discount = Math.max(0, Math.min(1, (d.discountPercent ?? 0) / 100));
  const valuePerHour = valueShare(d.valuePerHour, d.typicalValuePerHour);
  const critic = Math.max(0, Math.min(1, (d.criticScore ?? 0) / 100));
  const wishlist = d.wishlist ? 1 : 0;
  const installed = d.installed ? 1 : 0;
  const urgency = d.saleEndsInDays != null ? Math.max(0, Math.min(1, (7 - d.saleEndsInDays) / 7)) : 0;

  const score =
    weights.discount * discount +
    weights.valuePerHour * valuePerHour +
    weights.critic * critic +
    weights.wishlist * wishlist +
    weights.installed * installed +
    weights.urgency * urgency;

  return Number(score.toFixed(3));
}

export type PricePerHour = { valuePerHour?: number | null; currency?: string | null };

const currencyKey = (currency?: string | null) => (currency ?? "").trim().toUpperCase();

/** Median price per hour for each currency code, so prices are only compared with their own kind. */
export function typicalValuePerHour(prices: PricePerHour[]): Map<string, number> {
  const byCurrency = new Map<string, number[]>();
  for (const price of prices) {
    const value = positive(price.valuePerHour);
    if (value == null) continue;
    const key = currencyKey(price.currency);
    const values = byCurrency.get(key);
    if (values) values.push(value);
    else byCurrency.set(key, [value]);
  }
  const medians = new Map<string, number>();
  for (const [key, values] of byCurrency) {
    values.sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    medians.set(key, values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2);
  }
  return medians;
}

export type DealCandidate = Omit<DealInput, "typicalValuePerHour" | "saleEndsInDays"> & {
  id: string;
  title?: string | null;
  currency?: string | null;
  saleEndISO?: string | null;
};

export type DealReason =
  | { kind: "discount"; percent: number }
  | { kind: "price-per-hour"; amount: number; currency: string | null }
  | { kind: "critic-score"; score: number }
  | { kind: "sale-ends"; days: number };

export type DealPick = { id: string; score: number; reasons: DealReason[] };

const DAY_MS = 86_400_000;

/** Orders games to buy. Finished sales lose their discount and drop down the list. */
export function rankDeals(candidates: DealCandidate[], options: { now: number }): DealPick[] {
  const typical = typicalValuePerHour(candidates);
  const picks = candidates.map((deal) => {
    const end = deal.saleEndISO ? Date.parse(deal.saleEndISO) : Number.NaN;
    const daysLeft = Number.isNaN(end) ? null : (end - options.now) / DAY_MS;
    const ended = daysLeft != null && daysLeft < 0;
    const percent = ended ? null : positive(deal.discountPercent);
    // The stored price is the sale price, so it says nothing once the sale is over.
    const perHour = ended ? null : positive(deal.valuePerHour);
    const critic = positive(deal.criticScore);

    const reasons: DealReason[] = [];
    if (percent != null) reasons.push({ kind: "discount", percent });
    if (perHour != null) reasons.push({ kind: "price-per-hour", amount: perHour, currency: deal.currency ?? null });
    if (critic != null && critic <= 100) reasons.push({ kind: "critic-score", score: critic });
    if (daysLeft != null && !ended && percent != null) reasons.push({ kind: "sale-ends", days: Math.ceil(daysLeft) });

    const score = computeDealScore({
      ...deal,
      discountPercent: percent,
      valuePerHour: perHour,
      typicalValuePerHour: typical.get(currencyKey(deal.currency)),
      saleEndsInDays: ended ? null : daysLeft,
    });
    return { title: deal.title ?? "", pick: { id: deal.id, score, reasons } };
  });
  picks.sort(
    (a, b) => b.pick.score - a.pick.score || a.title.localeCompare(b.title) || a.pick.id.localeCompare(b.pick.id),
  );
  return picks.map(({ pick }) => pick);
}
