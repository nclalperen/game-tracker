import { describe, expect, it } from "vitest";
import { computeDealScore, rankDeals, typicalValuePerHour } from "../deals/score";

describe("computeDealScore", () => {
  it("returns 0 for empty input", () => {
    expect(computeDealScore({})).toBe(0);
  });

  it("rewards deeper discounts and urgency", () => {
    const baseline = computeDealScore({ discountPercent: 10, saleEndsInDays: 14 });
    const discounted = computeDealScore({ discountPercent: 50, saleEndsInDays: 2 });
    expect(discounted).toBeGreaterThan(baseline);
  });

  it("accounts for wishlist/install status", () => {
    const wishlistOnly = computeDealScore({ wishlist: true });
    const installed = computeDealScore({ wishlist: true, installed: true });
    expect(installed).toBeGreaterThan(wishlistOnly);
  });

  it("includes critic and value per hour signals", () => {
    const criticHeavy = computeDealScore({ criticScore: 90, valuePerHour: 3 });
    const criticLight = computeDealScore({ criticScore: 50, valuePerHour: 10 });
    expect(criticHeavy).toBeGreaterThan(criticLight);
  });

  it("judges value against the same currency when a reference is given", () => {
    const lira = computeDealScore({ valuePerHour: 15, typicalValuePerHour: 15 });
    const dollar = computeDealScore({ valuePerHour: 0.75, typicalValuePerHour: 0.75 });
    expect(lira).toBe(dollar);
    expect(computeDealScore({ valuePerHour: 30, typicalValuePerHour: 15 })).toBeLessThan(lira);
  });
});

describe("computeDealScore without a comparable price", () => {
  it("leaves value out instead of guessing", () => {
    const known = { discountPercent: 50, criticScore: 80 };
    const unknown = computeDealScore(known);
    expect(computeDealScore({ ...known, valuePerHour: 0.1 })).toBe(unknown);
    expect(computeDealScore({ ...known, valuePerHour: 900 })).toBe(unknown);
  });

  it("keeps the score between 0 and 1", () => {
    const best = { discountPercent: 100, criticScore: 100, wishlist: true, installed: true, saleEndsInDays: 0 };
    expect(computeDealScore(best)).toBe(1);
    expect(computeDealScore({ ...best, valuePerHour: 1, typicalValuePerHour: 2 })).toBe(1);
  });
});

describe("typicalValuePerHour", () => {
  it("takes the median within each currency", () => {
    const typical = typicalValuePerHour([
      { valuePerHour: 10, currency: "TRY" },
      { valuePerHour: 20, currency: "try" },
      { valuePerHour: 90, currency: "TRY" },
      { valuePerHour: 1, currency: "USD" },
      { valuePerHour: 2, currency: "USD" },
      { valuePerHour: 0, currency: "USD" },
      { valuePerHour: null, currency: "EUR" },
      { valuePerHour: 4, currency: "GBP" },
      { valuePerHour: 5, currency: null },
      { valuePerHour: 6 },
    ]);
    expect(Object.fromEntries(typical)).toEqual({ TRY: 20, USD: 1.5 });
  });
});

describe("rankDeals", () => {
  const now = Date.UTC(2026, 11, 21);
  const inDays = (days: number) => new Date(now + days * 86_400_000).toISOString();

  it("puts better deals first and returns amount and currency as data", () => {
    const picks = rankDeals(
      [
        { id: "full", title: "Full price", valuePerHour: 30, currency: "TRY", criticScore: 80 },
        { id: "sale", title: "On sale", valuePerHour: 10, currency: "TRY", criticScore: 80, discountPercent: 60, saleEndISO: inDays(2.5) },
      ],
      { now },
    );
    expect(picks.map((pick) => pick.id)).toEqual(["sale", "full"]);
    expect(picks[0].reasons).toEqual([
      { kind: "discount", percent: 60 },
      { kind: "price-per-hour", amount: 10, currency: "TRY" },
      { kind: "critic-score", score: 80 },
      { kind: "sale-ends", days: 3 },
    ]);
  });

  it("does not credit a sale that has ended", () => {
    const picks = rankDeals(
      [
        { id: "ended", discountPercent: 90, valuePerHour: 1, currency: "USD", saleEndISO: inDays(-1) },
        { id: "live", discountPercent: 20, valuePerHour: 2, currency: "USD", saleEndISO: inDays(5) },
      ],
      { now },
    );
    expect(picks[0].id).toBe("live");
    expect(picks[1]).toEqual({ id: "ended", score: 0, reasons: [] });
  });
});
