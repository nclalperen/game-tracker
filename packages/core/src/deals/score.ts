export type DealInput = {
  discountPercent?: number | null;
  priceFinal?: number | null;
  valuePerHour?: number | null;
  /**
   * What an hour usually costs in the same currency, from
   * `typicalValuePerHour`. Without it there is nothing to compare with, so
   * value is left out of the score.
   */
  typicalValuePerHour?: number | null;
  criticScore?: number | null;
  installed?: boolean;
  inLibrary?: boolean;
  wishlist?: boolean;
  saleEndsInDays?: number | null;
};

export const DEAL_WEIGHTS = {
  discount: 0.45,
  valuePerHour: 0.2,
  critic: 0.15,
  wishlist: 0.1,
  installed: 0.05,
  urgency: 0.05,
};

function positive(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export function computeDealScore(d: DealInput): number {
  const discount = Math.max(0, Math.min(1, (d.discountPercent ?? 0) / 100));
  const critic = Math.max(0, Math.min(1, (d.criticScore ?? 0) / 100));
  const urgency = d.saleEndsInDays != null ? Math.max(0, Math.min(1, (7 - d.saleEndsInDays) / 7)) : 0;

  let score =
    DEAL_WEIGHTS.discount * discount +
    DEAL_WEIGHTS.critic * critic +
    DEAL_WEIGHTS.wishlist * (d.wishlist ? 1 : 0) +
    DEAL_WEIGHTS.installed * (d.installed ? 1 : 0) +
    DEAL_WEIGHTS.urgency * urgency;

  const value = positive(d.valuePerHour);
  const typical = positive(d.typicalValuePerHour);
  if (value != null && typical != null) {
    score += DEAL_WEIGHTS.valuePerHour * Math.min(1, typical / value);
  } else {
    // Spread the missing weight over the other facts, so the scale stays 0 to 1.
    score /= 1 - DEAL_WEIGHTS.valuePerHour;
  }

  return Number(score.toFixed(3));
}

export type PricePerHour = { valuePerHour?: number | null; currency?: string | null };

const currencyKey = (currency?: string | null) => (currency ?? "").trim().toUpperCase();

/**
 * Median price per hour for each currency code, so prices are only compared
 * with their own kind. A currency with a single price has no median, because
 * that price would only be compared with itself.
 */
export function typicalValuePerHour(prices: PricePerHour[]): Map<string, number> {
  const byCurrency = new Map<string, number[]>();
  for (const price of prices) {
    const value = positive(price.valuePerHour);
    if (value == null) continue;
    const key = currencyKey(price.currency);
    if (!key) continue;
    const values = byCurrency.get(key);
    if (values) values.push(value);
    else byCurrency.set(key, [value]);
  }
  const medians = new Map<string, number>();
  for (const [key, values] of byCurrency) {
    if (values.length < 2) continue;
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
