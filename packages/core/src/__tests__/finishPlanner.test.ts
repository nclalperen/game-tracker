import { describe, expect, it } from "vitest";
import { modalSessionMinutes, planSessions, sittingMinutes, splitIntoSittings } from "../finishPlanner";

describe("modalSessionMinutes", () => {
  it("returns 0 when no valid sessions", () => {
    expect(modalSessionMinutes([])).toBe(0);
    expect(modalSessionMinutes([{ durationMs: null }, {}])).toBe(0);
  });

  it("ignores non-finite durations", () => {
    expect(
      modalSessionMinutes([
        { durationMs: -10 },
        { durationMs: Number.NaN },
        { durationMs: 30 * 60 * 1000 },
      ]),
    ).toBe(30);
  });

  it("computes median for odd/even collections", () => {
    expect(
      modalSessionMinutes([
        { durationMs: 15 * 60 * 1000 },
        { durationMs: 45 * 60 * 1000 },
        { durationMs: 30 * 60 * 1000 },
      ]),
    ).toBe(30);

    expect(
      modalSessionMinutes([
        { durationMs: 15 * 60 * 1000 },
        { durationMs: 45 * 60 * 1000 },
        { durationMs: 30 * 60 * 1000 },
        { durationMs: 60 * 60 * 1000 },
      ]),
    ).toBe(38);
  });
});

describe("planSessions", () => {
  it("returns empty plan when no remaining hours", () => {
    expect(planSessions(0, 30)).toEqual({ steps: [], totalMinutes: 0 });
  });

  it("uses modal minutes to size sessions", () => {
    const plan = planSessions(6, 45);
    expect(plan.totalMinutes).toBe(360);
    expect(plan.steps.length).toBeGreaterThan(0);
    expect(plan.steps.reduce((sum, step) => sum + step.minutes, 0)).toBe(360);
  });

  const minutesOf = (hours: number, modal: number) => planSessions(hours, modal).steps.map((step) => step.minutes);

  it("plans a very short game as one sitting", () => {
    expect(minutesOf(0.5, 60)).toEqual([30]);
  });

  it("does not split a short game into more sittings than it needs", () => {
    expect(minutesOf(2, 60)).toEqual([60, 60]);
  });

  it("keeps the usual session for 20 h left", () => {
    expect(minutesOf(20, 60)).toEqual(new Array(20).fill(60));
  });

  it("keeps the usual session for 60 h left", () => {
    expect(minutesOf(60, 60)).toEqual(new Array(60).fill(60));
  });

  it("keeps the usual session for 100 h left", () => {
    const minutes = minutesOf(100, 45);
    expect(minutes).toHaveLength(134);
    expect(minutes.slice(0, -1).every((value) => value === 45)).toBe(true);
    expect(minutes[133]).toBe(15);
    expect(minutes.reduce((sum, value) => sum + value, 0)).toBe(100 * 60);
  });

  it("evens out a tiny leftover with the sitting before it", () => {
    expect(minutesOf(1.01, 60)).toEqual([46, 15]);
    expect(minutesOf(61 / 60, 30)).toEqual([30, 16, 15]);
    expect(minutesOf(3.05, 180)).toEqual([168, 15]);
    expect(minutesOf(21 / 60, 20)).toEqual([11, 10]);
  });

  it("never ends on a stub, and needs no extra sitting for it", () => {
    for (const sitting of [30, 60, 120, 180]) {
      for (let total = sitting; total <= sitting * 4; total += 1) {
        const minutes = splitIntoSittings(total, sitting);
        expect(minutes).toHaveLength(Math.ceil(total / sitting));
        expect(minutes.reduce((sum, value) => sum + value, 0)).toBe(total);
        expect(Math.min(...minutes)).toBeGreaterThanOrEqual(15);
        expect(Math.max(...minutes)).toBeLessThanOrEqual(sitting);
      }
    }
  });

  it("gives a leftover worth playing its own sitting", () => {
    expect(minutesOf(1.25, 60)).toEqual([60, 15]);
    expect(minutesOf(1.5, 60)).toEqual([60, 30]);
    expect(minutesOf(3.5, 180)).toEqual([180, 30]);
    expect(minutesOf(4, 180)).toEqual([180, 60]);
  });

  it("covers all the time left and never plans a sitting longer than the time chosen", () => {
    for (const hours of [0.1, 0.5, 1, 3.3, 7.75, 20, 60, 100, 250]) {
      for (const modal of [0, 1, 20, 38, 45, 60, 90, 180, 700]) {
        const plan = planSessions(hours, modal);
        const total = plan.steps.reduce((sum, step) => sum + step.minutes, 0);
        expect(total).toBe(plan.totalMinutes);
        expect(Math.max(...plan.steps.map((step) => step.minutes))).toBeLessThanOrEqual(sittingMinutes(modal));
      }
    }
  });

  it("falls back to an hour when no session is recorded", () => {
    expect(minutesOf(3, 0)).toEqual([60, 60, 60]);
  });

  it("spaces dates by the requested pace", () => {
    const now = new Date(2026, 11, 21, 20, 0).getTime();
    const days = (perWeek?: number) =>
      planSessions(4, 60, { now, sessionsPerWeek: perWeek }).steps.map((step) =>
        new Date(step.dateSuggestion!).getDate(),
      );
    expect(days()).toEqual([21, 23, 25, 27]);
    expect(days(7)).toEqual([21, 22, 23, 24]);
    expect(days(1)).toEqual([21, 28, 4, 11]);
  });

  it("stays bounded when the length data is absurd", () => {
    expect(planSessions(1_000_000, 45).steps).toHaveLength(1000);
  });
});

describe("sittingMinutes", () => {
  it("keeps a normal session and bounds the extremes", () => {
    expect(sittingMinutes(45)).toBe(45);
    expect(sittingMinutes(3)).toBe(20);
    expect(sittingMinutes(840)).toBe(180);
  });

  it("uses an hour when there is nothing to go on", () => {
    expect([0, -5, Number.NaN, null, undefined].map((value) => sittingMinutes(value))).toEqual([60, 60, 60, 60, 60]);
  });
});

describe("splitIntoSittings", () => {
  it("returns nothing for invalid input", () => {
    expect(splitIntoSittings(0, 60)).toEqual([]);
    expect(splitIntoSittings(60, 0)).toEqual([]);
  });
});
