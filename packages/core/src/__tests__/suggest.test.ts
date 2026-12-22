import { describe, expect, it } from "vitest";
import {
  describeLeftOut,
  describeMoreSittings,
  describePick,
  describeReason,
  hasKnownFacts,
  orderForLead,
  pickAlternatives,
  rankPlayNext,
  type LeftOut,
  type PlayCandidate,
  type PlayGroup,
  type PlayPick,
  type RankOptions,
} from "../suggest";

const NOW = Date.UTC(2026, 11, 21, 20);
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const rank = (games: PlayCandidate[], options: Partial<RankOptions> = {}) =>
  rankPlayNext(games, { now: NOW, ...options });
const ids = (games: PlayCandidate[], options?: Partial<RankOptions>) => rank(games, options).picks.map((p) => p.id);
const signal = (game: PlayCandidate, key: string, options?: Partial<RankOptions>) =>
  rank([game], options).picks[0].signals.find((entry) => entry.key === key)!;

describe("rankPlayNext: which games are considered", () => {
  const library: PlayCandidate[] = [
    { id: "backlog", status: "Backlog" },
    { id: "owned", status: "Owned" },
    { id: "playing", status: "Playing" },
    { id: "beaten", status: "Beaten", criticScore: 97 },
    { id: "abandoned", status: "Abandoned", criticScore: 96 },
    { id: "wishlist", status: "Wishlist", criticScore: 95 },
  ];

  it("leaves out finished, abandoned and unowned games and says why", () => {
    const result = rank(library);
    expect(result.picks.map((p) => p.id).sort()).toEqual(["backlog", "owned", "playing"]);
    expect(result.leftOut).toEqual([
      { id: "beaten", why: "finished" },
      { id: "abandoned", why: "abandoned" },
      { id: "wishlist", why: "wishlist" },
    ]);
  });

  it("brings each kind back only when asked", () => {
    expect(ids(library, { includeFinished: true })).toContain("beaten");
    expect(ids(library, { includeFinished: true })).not.toContain("abandoned");
    expect(ids(library, { includeAbandoned: true })).toContain("abandoned");
    expect(ids(library, { includeAbandoned: true })).not.toContain("beaten");
    expect(ids(library, { includeFinished: true, includeAbandoned: true })).not.toContain("wishlist");
  });

  it("treats a game played past its usual length as probably finished", () => {
    const game = { id: "done", status: "Owned", playedMinutes: 13 * 60, hoursToBeat: 11 };
    expect(rank([game])).toEqual({ picks: [], leftOut: [{ id: "done", why: "probably-finished" }] });
    expect(rank([game], { includeFinished: true }).picks[0].group).toBe("play-again");
  });

  it("offers a finished game as a full replay, without credit for momentum", () => {
    const game = { id: "g", status: "Beaten", playedMinutes: 480, hoursToBeat: 12, lastPlayedISO: daysAgo(1) };
    const pick = rank([game], { includeFinished: true }).picks[0];
    expect(pick).toMatchObject({ group: "play-again", minutesLeft: 720 });
    expect(pick.signals[0]).toMatchObject({ points: 8, reason: { kind: "finished", certain: true } });
  });

  it("keeps a game the person is still playing past its usual length", () => {
    const pick = rank([
      { id: "endless", status: "Playing", playedMinutes: 90 * 60, hoursToBeat: 20, lastPlayedISO: daysAgo(1) },
    ]).picks[0];
    expect(pick.group).toBe("keep-going");
    expect(pick.sittingsLeft).toBeNull();
    expect(pick.signals[1].reason.kind).toBe("past-usual-length");
  });

  it("honours skipped ids and tags", () => {
    const games = [
      { id: "a", tags: ["Co-op"] },
      { id: "b", tags: ["Horror", "Co-op"] },
      { id: "c", tags: ["Puzzle"] },
    ];
    expect(rank(games, { mustTags: ["co-op"], avoidTags: ["HORROR"] })).toMatchObject({
      picks: [{ id: "a" }],
      leftOut: [
        { id: "b", why: "avoided-tag" },
        { id: "c", why: "missing-tag" },
      ],
    });
    expect(rank(games, { skipIds: ["a"] }).leftOut).toEqual([{ id: "a", why: "skipped" }]);
  });

  it("counts copies of one game once and uses everything known about it", () => {
    const { picks, leftOut } = rank([
      { id: "steam", gameId: "hades", status: "Owned", installed: true },
      { id: "epic", gameId: "hades", status: "Playing", playedMinutes: 300, hoursToBeat: 20, lastPlayedISO: daysAgo(2) },
      { id: "gog", gameId: "gris", status: "Beaten" },
      { id: "xbox", gameId: "gris", status: "Backlog" },
    ]);
    expect(picks).toHaveLength(1);
    expect(picks[0]).toMatchObject({ id: "epic", minutesLeft: 900 });
    expect(picks[0].signals[3].reason.kind).toBe("installed");
    expect(leftOut).toEqual([{ id: "gog", why: "finished" }]);
    expect(ids([{ id: "steam", gameId: "x" }, { id: "epic", gameId: "x" }], { skipIds: ["epic"] })).toEqual([]);
  });
});

describe("rankPlayNext: order", () => {
  it("prefers the game someone is in the middle of", () => {
    const shared = { hoursToBeat: 12, criticScore: 80 };
    expect(
      ids([
        { id: "new", status: "Backlog", ...shared },
        { id: "stale", status: "Playing", playedMinutes: 60, lastPlayedISO: daysAgo(200), ...shared },
        { id: "recent", status: "Playing", playedMinutes: 60, lastPlayedISO: daysAgo(3), ...shared },
      ]),
    ).toEqual(["recent", "stale", "new"]);
  });

  it("uses time to beat: a shorter game wins when all else is equal", () => {
    const games = [100, 8, 30, 2].map((hoursToBeat) => ({ id: `${hoursToBeat}h`, hoursToBeat, criticScore: 80 }));
    expect(ids(games)).toEqual(["2h", "8h", "30h", "100h"]);
  });

  it("lets the time available change the order", () => {
    const games = [
      { id: "long-great", hoursToBeat: 9, criticScore: 90 },
      { id: "short-good", hoursToBeat: 1, criticScore: 74 },
    ];
    expect(ids(games, { sittingMinutes: 30 })).toEqual(["short-good", "long-great"]);
    expect(ids(games, { sittingMinutes: 180 })).toEqual(["short-good", "long-great"].reverse());
  });

  it("does not bury or reward a game for missing facts", () => {
    expect(
      ids([
        { id: "unknown" },
        { id: "poor", hoursToBeat: 60, criticScore: 55, installed: false },
        { id: "good", hoursToBeat: 4, criticScore: 88, installed: true },
      ]),
    ).toEqual(["good", "unknown", "poor"]);
  });

  it("puts the longest-waiting game first when nothing sets games apart", () => {
    expect(
      ids([
        { id: "3", title: "B, no date" },
        { id: "4", title: "A, no date" },
        { id: "2", title: "Newer", addedISO: "2025-01-01" },
        { id: "1", title: "Older", addedISO: "2020-01-01" },
      ]),
    ).toEqual(["1", "2", "4", "3"]);
  });

  it("is deterministic whatever order the games arrive in", () => {
    const games = Array.from({ length: 40 }, (_, n) => ({
      id: `g${n}`,
      title: `Game ${n % 7}`,
      hoursToBeat: (n * 7) % 30,
      criticScore: 60 + ((n * 11) % 40),
    }));
    expect(ids([...games].reverse())).toEqual(ids(games));
  });

  it("follows custom weights", () => {
    const games = [
      { id: "classic", criticScore: 95, hoursToBeat: 80 },
      { id: "tiny", criticScore: 60, hoursToBeat: 1 },
    ];
    expect(ids(games)[0]).toBe("tiny");
    expect(ids(games, { weights: { length: 0 } })[0]).toBe("classic");
  });
});

describe("rankPlayNext: scores and reasons", () => {
  it("adds up to the score, within 0 to 100", () => {
    const games: PlayCandidate[] = [
      { id: "best", status: "Playing", playedMinutes: 600, lastPlayedISO: daysAgo(0), hoursToBeat: 10.5, criticScore: 99, installed: true },
      { id: "worst", hoursToBeat: 500, criticScore: 5, installed: false },
      { id: "blank" },
    ];
    const { picks } = rank(games);
    for (const pick of picks) {
      expect(pick.signals.map((s) => s.key)).toEqual(["progress", "length", "critics", "installed"]);
      expect(pick.score).toBe(pick.signals.reduce((sum, s) => sum + s.points, 0));
    }
    expect(picks[0]).toMatchObject({ id: "best", score: 100 });
    expect(picks[2]).toMatchObject({ id: "worst", score: 8 });
  });

  it("splits the time left into sittings of the length asked for", () => {
    const game = { id: "g", playedMinutes: 9.5 * 60, hoursToBeat: 13, lastPlayedISO: daysAgo(3) };
    expect(signal(game, "length", { sittingMinutes: 60 }).reason).toEqual({
      kind: "time-left",
      hoursLeft: 3.5,
      sittings: 4,
      sittingMinutes: 60,
      lastIsShorter: true,
    });
    expect(signal(game, "length", { sittingMinutes: 180 }).reason).toMatchObject({ sittings: 2, lastIsShorter: true });
    expect(signal(game, "length", { sittingMinutes: 30 }).reason).toMatchObject({ sittings: 7, lastIsShorter: false });
  });

  it("ignores values that make no sense", () => {
    const pick = rank([
      {
        id: "odd",
        status: "Playing",
        playedMinutes: Number.NaN,
        hoursToBeat: -3,
        criticScore: 400,
        lastPlayedISO: "not a date",
      },
    ]).picks[0];
    expect(pick.signals.map((s) => s.reason.kind)).toEqual([
      "started",
      "length-unknown",
      "critic-score-unknown",
      "install-unknown",
    ]);
    expect(signal({ id: "never", status: "Playing", lastPlayedISO: "1970-01-01T00:00:00Z" }, "progress").reason.kind).toBe("started");
    expect(signal({ id: "clock", status: "Playing", lastPlayedISO: daysAgo(-2) }, "progress").reason).toEqual({
      kind: "last-played",
      daysAgo: 0,
    });
  });
});

describe("hasKnownFacts", () => {
  const known = (game: Partial<PlayCandidate>) => hasKnownFacts(rank([{ id: "g", ...game }]).picks[0]);

  it("needs more than a title, a status or an install", () => {
    expect(known({})).toBe(false);
    expect(known({ title: "Only a name", status: "Backlog", installed: true, tags: ["RPG"] })).toBe(false);
  });

  it("accepts a length, a score or any sign of play", () => {
    expect(known({ hoursToBeat: 8 })).toBe(true);
    expect(known({ criticScore: 60 })).toBe(true);
    expect(known({ status: "Playing" })).toBe(true);
    expect(known({ playedMinutes: 90 })).toBe(true);
  });
});

describe("orderForLead", () => {
  it("puts games of unknown length after the rest, and bare titles last", () => {
    const { picks } = rank([
      { id: "title only" },
      { id: "no length", status: "Playing", criticScore: 95, lastPlayedISO: daysAgo(1) },
      { id: "poor", hoursToBeat: 90, criticScore: 40 },
      { id: "good", hoursToBeat: 5, criticScore: 80 },
    ]);
    expect(picks[0].id).toBe("no length");
    expect(orderForLead(picks).map((p) => p.id)).toEqual(["good", "poor", "no length", "title only"]);
  });
});

describe("rankPlayNext: sittings ticked in a saved plan", () => {
  const game: PlayCandidate = { id: "g", status: "Backlog", hoursToBeat: 3.5 };
  const withPlan = (doneMinutes: number, leftMinutes: number, extra: Partial<PlayCandidate> = {}) =>
    rank([{ ...game, ...extra, plan: { doneMinutes, leftMinutes } }], { includeFinished: true }).picks[0];

  it("counts them as played", () => {
    const pick = withPlan(120, 90);
    expect(pick).toMatchObject({ group: "keep-going", minutesLeft: 90, sittingsLeft: 2 });
    expect(describePick(pick)).toBe(
      "You've started it and have about 1.5 h left: 2 sittings of 1 h, the last one shorter.",
    );
  });

  it("does not count them twice once the playtime is recorded too", () => {
    expect(withPlan(120, 90, { playedMinutes: 120 }).minutesLeft).toBe(90);
    expect(withPlan(120, 90, { playedMinutes: 150 }).minutesLeft).toBe(60);
  });

  it("follows a game length that was corrected later", () => {
    expect(withPlan(120, 90, { hoursToBeat: 5 }).minutesLeft).toBe(180);
  });

  it("changes nothing while no sitting is ticked", () => {
    expect(withPlan(0, 60)).toMatchObject({ group: "start-fresh", minutesLeft: 210 });
  });

  it("knows when the whole plan is done", () => {
    const pick = withPlan(210, 0);
    expect(pick).toMatchObject({ minutesLeft: null, sittingsLeft: null });
    expect(describePick(pick)).toBe("You've started it. You've done every sitting you planned.");
  });

  it("does not hold an old, completed plan against a replay", () => {
    expect(withPlan(210, 0, { status: "Beaten" })).toMatchObject({ group: "play-again", minutesLeft: 210 });
  });
});

describe("pickAlternatives", () => {
  const pick = (id: string, group: PlayGroup): PlayPick => ({
    id,
    group,
    score: 0,
    signals: [],
    minutesLeft: null,
    sittingsLeft: null,
  });
  const others = (picks: PlayPick[], leadId: string, count?: number) =>
    pickAlternatives(picks, leadId, count).map((p) => p.id);

  it("offers a game to keep going with, however low it ranks", () => {
    const picks = [
      pick("a", "start-fresh"),
      pick("b", "start-fresh"),
      pick("c", "start-fresh"),
      pick("d", "start-fresh"),
      pick("e", "keep-going"),
    ];
    expect(others(picks, "a")).toEqual(["b", "c", "e"]);
    expect(others(picks, "a", 1)).toEqual(["e"]);
  });

  it("covers the other groups before repeating the lead's", () => {
    const picks = [
      pick("a", "keep-going"),
      pick("b", "keep-going"),
      pick("c", "keep-going"),
      pick("d", "start-fresh"),
      pick("e", "pick-back-up"),
    ];
    expect(others(picks, "a")).toEqual(["b", "d", "e"]);
  });

  it("copes with small lists and an unknown lead", () => {
    expect(others([pick("a", "start-fresh")], "a")).toEqual([]);
    expect(others([], "a")).toEqual([]);
    expect(others([pick("a", "start-fresh")], "gone")).toEqual(["a"]);
  });
});

describe("wording", () => {
  const text = (game: Omit<PlayCandidate, "id">, options?: Partial<RankOptions>) =>
    describePick(rank([{ id: "g", ...game }], options).picks[0]);

  it("explains each kind of pick", () => {
    expect(
      text({ playedMinutes: 570, hoursToBeat: 13, lastPlayedISO: daysAgo(3), criticScore: 87, installed: true }),
    ).toBe("You played it 3 days ago and have about 3.5 h left: 4 sittings of 1 h, the last one shorter. Critics gave it 87, and it's already installed.");
    expect(text({ hoursToBeat: 1.5, criticScore: 88 }, { sittingMinutes: 120 })).toBe(
      "You haven't started it. It takes about 1.5 h: one sitting. Critics gave it 88.",
    );
    expect(text({ status: "Playing", criticScore: 65 })).toBe(
      "You've started it. There's no length on record, so we can't tell how long it takes.",
    );
    expect(
      text({ status: "Beaten", playedMinutes: 840, hoursToBeat: 11.5, lastPlayedISO: daysAgo(800) }, { includeFinished: true }),
    ).toBe("You've finished it before. A replay takes about 12 h: 12 sittings of 1 h, the last one shorter.");
    expect(
      text({ status: "Playing", playedMinutes: 5400, hoursToBeat: 20, lastPlayedISO: daysAgo(1), installed: true }),
    ).toBe("You played it yesterday. You're past its usual length: it usually takes 20 h and you've played 90 h. It's already installed.");
  });

  it("mentions a shorter last sitting only when there is one", () => {
    const length = (hoursToBeat: number, sittingMinutes: number) =>
      describeReason(signal({ id: "g", hoursToBeat }, "length", { sittingMinutes }).reason);
    expect(length(3.5, 180)).toBe("3.5 h to go, 2 sittings of 3 h, the last one shorter");
    expect(length(6, 180)).toBe("6 h to go, 2 sittings of 3 h");
    expect(length(2, 180)).toBe("2 h to go, one sitting");
    expect(length(1.01, 60)).toBe("1 h to go, 2 sittings of up to 1 h");
    expect(length(2.05, 60)).toBe("2 h to go, 3 sittings of 1 h, the last two shorter");
  });

  it("sums up the sittings that are not on screen", () => {
    expect(describeMoreSittings([])).toBeNull();
    expect(describeMoreSittings([30])).toBe("Then one more of 30 min.");
    expect(describeMoreSittings([60, 60])).toBe("Then 2 more of 1 h.");
    expect(describeMoreSittings([60, 60, 20])).toBe("Then 3 more of 1 h, the last one shorter.");
    expect(describeMoreSittings([60, 60, 48, 15])).toBe("Then 4 more of 1 h, the last two shorter.");
    expect(describeMoreSittings([48, 15])).toBe("Then 2 more of 48 min, the last one shorter.");
    expect(describeMoreSittings([60, 30, 60])).toBe("Then 3 more.");
    expect(describeMoreSittings([30, 60])).toBe("Then 2 more.");
  });

  it("names a few games that were left out, and counts many", () => {
    const titleOf = (id: string) => `Game ${id}`;
    const finished = (count: number): LeftOut[] =>
      Array.from({ length: count }, (_, n) => ({ id: String(n + 1), why: "finished" }));
    expect(describeLeftOut([...finished(2), { id: "9", why: "probably-finished" }], titleOf)).toBe(
      "Left out unless you ask: Game 1 (finished), Game 2 (finished), Game 9 (probably finished).",
    );
    expect(describeLeftOut([...finished(4), { id: "9", why: "abandoned" }], titleOf)).toBe(
      "Left out unless you ask: 4 finished games, Game 9 (abandoned).",
    );
    expect(describeLeftOut([{ id: "9", why: "wishlist" }, { id: "8", why: "skipped" }], titleOf)).toBeNull();
  });

  it("uses plain characters only", () => {
    const reasons = rank([{ id: "a", hoursToBeat: 0.4 }, { id: "b" }]).picks.flatMap((p) => p.signals.map((s) => describeReason(s.reason)));
    for (const line of reasons) expect(line).toMatch(/^[\x20-\x7e]+$/);
  });
});
