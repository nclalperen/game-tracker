import { splitIntoSittings, sittingMinutes } from "./finishPlanner";

/**
 * Ranks games to play next from facts the app already stores. Pure: no clock,
 * storage or network, so the same input always gives the same order.
 *
 * Reasons are returned as data, and `suggestText.ts` turns them into sentences.
 */
export type PlayCandidate = {
  id: string;
  /** Copies of one game (several stores or accounts) share this and count once. */
  gameId?: string | null;
  title?: string | null;
  status?: string | null;
  playedMinutes?: number | null;
  lastPlayedISO?: string | null;
  hoursToBeat?: number | null;
  /** 0 to 100. */
  criticScore?: number | null;
  /** Leave unset when unknown; `false` means "needs a download". */
  installed?: boolean | null;
  addedISO?: string | null;
  tags?: string[] | null;
  /** The saved plan, if there is one: minutes in ticked sittings and in open ones. */
  plan?: { doneMinutes: number; leftMinutes: number } | null;
};

export type PlayGroup = "keep-going" | "pick-back-up" | "start-fresh" | "play-again";
export type SignalKey = "progress" | "length" | "critics" | "installed";
export type SignalWeights = Record<SignalKey, number>;

export type PlayReason =
  | { kind: "last-played"; daysAgo: number }
  | { kind: "started" }
  | { kind: "not-started" }
  /** `certain` is false when only the playtime suggests it. */
  | { kind: "finished"; certain: boolean }
  | { kind: "time-left"; hoursLeft: number; sittings: number; sittingMinutes: number; lastIsShorter: boolean }
  /** Every sitting of the saved plan is ticked and no time is left. */
  | { kind: "plan-done" }
  | { kind: "past-usual-length"; playedHours: number; hoursToBeat: number }
  | { kind: "length-unknown" }
  | { kind: "critic-score"; score: number }
  | { kind: "critic-score-unknown" }
  | { kind: "installed" }
  | { kind: "not-installed" }
  | { kind: "install-unknown" };

export type PlaySignal = { key: SignalKey; points: number; max: number; reason: PlayReason };

export type PlayPick = {
  id: string;
  /** Sum of the signal points, out of 100 with the default weights. */
  score: number;
  group: PlayGroup;
  signals: PlaySignal[];
  minutesLeft: number | null;
  sittingsLeft: number | null;
};

export type LeftOutWhy =
  | "finished"
  | "probably-finished"
  | "abandoned"
  | "wishlist"
  | "skipped"
  | "missing-tag"
  | "avoided-tag";

export type LeftOut = { id: string; why: LeftOutWhy };
export type RankResult = { picks: PlayPick[]; leftOut: LeftOut[] };

export type RankOptions = {
  /** Current time in epoch milliseconds. */
  now: number;
  /** Minutes the person has, or their usual session. Defaults to an hour. */
  sittingMinutes?: number | null;
  includeFinished?: boolean;
  includeAbandoned?: boolean;
  /** Ids the person asked not to see for now. */
  skipIds?: Iterable<string>;
  /** Keep only games with at least one of these tags. */
  mustTags?: string[];
  avoidTags?: string[];
  weights?: Partial<SignalWeights>;
};

export const DEFAULT_WEIGHTS: SignalWeights = { progress: 30, length: 30, critics: 30, installed: 10 };

const DAY_MS = 86_400_000;
const STARTED_MINUTES = 30;
const FRESH_DAYS = 14;
const STALE_DAYS = 90;
const KEEP_GOING_DAYS = 30;
/** At this many sittings a game earns no points for being quick to finish. */
const LONG_GAME_SITTINGS = 40;

// Shares of a signal's points. Unknown facts land near the middle, so a game
// is neither rewarded nor buried for missing data.
const PROGRESS_NOT_STARTED = 0.25;
const PROGRESS_STALE = 0.3;
const PROGRESS_UNKNOWN_DATE = 0.6;
const LENGTH_UNKNOWN = 0.4;
const CRITICS_UNKNOWN = 0.5;
const INSTALL_UNKNOWN = 0.5;
const CRITICS_FLOOR = 50;
const CRITICS_CEILING = 95;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

function positive(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

type Facts = {
  id: string;
  title: string;
  status: string;
  playedMinutes: number;
  daysAgo: number | null;
  hoursToBeat: number | null;
  criticScore: number | null;
  installed: boolean | null;
  added: number;
  tags: string[];
  plan: { doneMinutes: number; leftMinutes: number } | null;
};

function readFacts(candidate: PlayCandidate, now: number): Facts {
  const lastPlayed = candidate.lastPlayedISO ? Date.parse(candidate.lastPlayedISO) : Number.NaN;
  const added = candidate.addedISO ? Date.parse(candidate.addedISO) : Number.NaN;
  const critic = candidate.criticScore;
  return {
    id: candidate.id,
    title: candidate.title ?? "",
    status: (candidate.status ?? "").trim().toLowerCase(),
    playedMinutes: positive(candidate.playedMinutes) ?? 0,
    // Steam reports 1970 for games that were never launched.
    daysAgo: lastPlayed > 0 ? Math.max(0, Math.floor((now - lastPlayed) / DAY_MS)) : null,
    hoursToBeat: positive(candidate.hoursToBeat),
    criticScore: critic != null && Number.isFinite(critic) && critic >= 0 && critic <= 100 ? critic : null,
    installed: candidate.installed ?? null,
    added: Number.isNaN(added) ? Number.POSITIVE_INFINITY : added,
    tags: (candidate.tags ?? []).map((tag) => tag.toLowerCase()),
    plan: candidate.plan ?? null,
  };
}

/** Highest first: which copy's status speaks for the game. */
const STATUS_ORDER = ["playing", "beaten", "abandoned", "backlog", "owned", "wishlist"];

function statusRank(status: string): number {
  const index = STATUS_ORDER.indexOf(status);
  return index === -1 ? STATUS_ORDER.indexOf("owned") : index;
}

function mergeCopies(copies: Facts[]): Facts {
  if (copies.length === 1) return copies[0];
  const lead = [...copies].sort(
    (a, b) => statusRank(a.status) - statusRank(b.status) || b.playedMinutes - a.playedMinutes,
  )[0];
  const days = copies.map((copy) => copy.daysAgo).filter((value): value is number => value != null);
  return {
    ...lead,
    playedMinutes: Math.max(...copies.map((copy) => copy.playedMinutes)),
    daysAgo: days.length ? Math.min(...days) : null,
    hoursToBeat: lead.hoursToBeat ?? copies.find((copy) => copy.hoursToBeat != null)?.hoursToBeat ?? null,
    criticScore: lead.criticScore ?? copies.find((copy) => copy.criticScore != null)?.criticScore ?? null,
    installed: copies.some((copy) => copy.installed)
      ? true
      : copies.some((copy) => copy.installed === false)
        ? false
        : null,
    added: Math.min(...copies.map((copy) => copy.added)),
    tags: Array.from(new Set(copies.flatMap((copy) => copy.tags))),
    plan: lead.plan ?? copies.find((copy) => copy.plan != null)?.plan ?? null,
  };
}

function progressSignal(facts: Facts, started: boolean, replay: boolean): [number, PlayReason] {
  // A finished game has no momentum left, however recently it was played.
  if (replay) return [PROGRESS_NOT_STARTED, { kind: "finished", certain: facts.status === "beaten" }];
  if (!started) return [PROGRESS_NOT_STARTED, { kind: "not-started" }];
  if (facts.daysAgo == null) return [PROGRESS_UNKNOWN_DATE, { kind: "started" }];
  const faded = clamp01((facts.daysAgo - FRESH_DAYS) / (STALE_DAYS - FRESH_DAYS));
  return [1 - faded * (1 - PROGRESS_STALE), { kind: "last-played", daysAgo: facts.daysAgo }];
}

/**
 * Takes ticked sittings off the time left. The recorded playtime may or may not
 * include them already, so the plan's open sittings decide how much to take off.
 */
function afterTicks(minutesLeft: number, plan: { doneMinutes: number; leftMinutes: number }): number {
  return Math.max(0, minutesLeft - plan.doneMinutes, Math.min(minutesLeft, plan.leftMinutes));
}

function rate(facts: Facts, sitting: number, weights: SignalWeights): PlayPick & { exact: number } {
  const playedHours = facts.playedMinutes / 60;
  const pastLength = facts.hoursToBeat != null && playedHours >= facts.hoursToBeat;
  const replay = facts.status === "beaten" || (pastLength && facts.status !== "playing");
  // A completed plan of a finished game belongs to the last time it was played.
  const ticked =
    facts.plan != null && facts.plan.doneMinutes > 0 && !(replay && facts.plan.leftMinutes <= 0) ? facts.plan : null;
  const started = facts.playedMinutes >= STARTED_MINUTES || facts.status === "playing" || ticked != null;
  const fullMinutes =
    facts.hoursToBeat != null && (replay || !pastLength)
      ? Math.max(1, Math.round(facts.hoursToBeat * 60 - (replay ? 0 : facts.playedMinutes)))
      : null;
  const remaining = fullMinutes != null && ticked ? afterTicks(fullMinutes, ticked) : fullMinutes;
  const planDone = remaining === 0;
  const minutesLeft = planDone ? null : remaining;
  const sittings = minutesLeft != null ? splitIntoSittings(minutesLeft, sitting) : [];
  const sittingsLeft = minutesLeft != null ? sittings.length : null;

  const length: [number, PlayReason] =
    minutesLeft != null && sittingsLeft != null
      ? [
          clamp01(1 - Math.log(sittingsLeft) / Math.log(LONG_GAME_SITTINGS)),
          {
            kind: "time-left",
            hoursLeft: minutesLeft / 60,
            sittings: sittingsLeft,
            sittingMinutes: sitting,
            lastIsShorter: sittings[sittings.length - 1] < sitting,
          },
        ]
      : planDone
        ? [1, { kind: "plan-done" }]
        : [
          LENGTH_UNKNOWN,
          pastLength
            ? { kind: "past-usual-length", playedHours, hoursToBeat: facts.hoursToBeat! }
            : { kind: "length-unknown" },
        ];
  const critics: [number, PlayReason] =
    facts.criticScore != null
      ? [
          clamp01((facts.criticScore - CRITICS_FLOOR) / (CRITICS_CEILING - CRITICS_FLOOR)),
          { kind: "critic-score", score: facts.criticScore },
        ]
      : [CRITICS_UNKNOWN, { kind: "critic-score-unknown" }];
  const installed: [number, PlayReason] =
    facts.installed == null
      ? [INSTALL_UNKNOWN, { kind: "install-unknown" }]
      : facts.installed
        ? [1, { kind: "installed" }]
        : [0, { kind: "not-installed" }];

  const shares: Record<SignalKey, [number, PlayReason]> = {
    progress: progressSignal(facts, started, replay),
    length,
    critics,
    installed,
  };
  const keys: SignalKey[] = ["progress", "length", "critics", "installed"];
  const signals = keys.map((key) => {
    const [share, reason] = shares[key];
    return { key, points: Math.round(share * weights[key]), max: weights[key], reason };
  });

  const group: PlayGroup = replay
    ? "play-again"
    : !started
      ? "start-fresh"
      : facts.daysAgo == null || facts.daysAgo <= KEEP_GOING_DAYS
        ? "keep-going"
        : "pick-back-up";

  return {
    id: facts.id,
    // The total is the sum of the points shown, so the breakdown always adds up.
    score: signals.reduce((sum, signal) => sum + signal.points, 0),
    exact: keys.reduce((sum, key) => sum + shares[key][0] * weights[key], 0),
    group,
    signals,
    minutesLeft,
    sittingsLeft,
  };
}

function whyLeftOut(
  facts: Facts,
  options: RankOptions,
  skip: Set<string>,
  must: string[],
  avoid: string[],
): LeftOutWhy | null {
  if (facts.status === "wishlist") return "wishlist";
  if (facts.status === "beaten") {
    if (!options.includeFinished) return "finished";
  } else if (facts.status === "abandoned") {
    if (!options.includeAbandoned) return "abandoned";
  } else if (
    facts.status !== "playing" &&
    facts.hoursToBeat != null &&
    facts.playedMinutes >= facts.hoursToBeat * 60 &&
    !options.includeFinished
  ) {
    return "probably-finished";
  }
  if (skip.has(facts.id)) return "skipped";
  if (avoid.some((tag) => facts.tags.includes(tag))) return "avoided-tag";
  if (must.length && !must.some((tag) => facts.tags.includes(tag))) return "missing-tag";
  return null;
}

export function rankPlayNext(candidates: PlayCandidate[], options: RankOptions): RankResult {
  const weights = { ...DEFAULT_WEIGHTS, ...options.weights };
  const sitting = sittingMinutes(options.sittingMinutes);
  const skip = new Set(options.skipIds ?? []);
  const lower = (tags?: string[]) => (tags ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean);
  const must = lower(options.mustTags);
  const avoid = lower(options.avoidTags);

  const copiesByGame = new Map<string, Facts[]>();
  for (const candidate of candidates) {
    const key = candidate.gameId ? `game:${candidate.gameId}` : `item:${candidate.id}`;
    const facts = readFacts(candidate, options.now);
    const copies = copiesByGame.get(key);
    if (copies) copies.push(facts);
    else copiesByGame.set(key, [facts]);
  }

  const leftOut: LeftOut[] = [];
  const rated: Array<{ facts: Facts; pick: ReturnType<typeof rate> }> = [];
  for (const copies of copiesByGame.values()) {
    const facts = mergeCopies(copies);
    // Skipping any copy skips the game.
    const skipped = copies.some((copy) => skip.has(copy.id)) ? new Set([facts.id]) : skip;
    const why = whyLeftOut(facts, options, skipped, must, avoid);
    if (why) leftOut.push({ id: facts.id, why });
    else rated.push({ facts, pick: rate(facts, sitting, weights) });
  }

  rated.sort(
    (a, b) =>
      b.pick.score - a.pick.score ||
      b.pick.exact - a.pick.exact ||
      // Nothing sets them apart: the one waiting longest goes first.
      (a.facts.added === b.facts.added ? 0 : a.facts.added - b.facts.added) ||
      a.facts.title.localeCompare(b.facts.title) ||
      a.facts.id.localeCompare(b.facts.id),
  );

  return { picks: rated.map(({ pick: { exact: _exact, ...pick } }) => pick), leftOut };
}

/** False when nothing is known about a game beyond its title, so there is no reason to give. */
export function hasKnownFacts(pick: PlayPick): boolean {
  return pick.signals.some(
    ({ reason }) =>
      reason.kind === "last-played" ||
      reason.kind === "started" ||
      reason.kind === "time-left" ||
      reason.kind === "past-usual-length" ||
      reason.kind === "critic-score",
  );
}

/**
 * Puts the games that can lead first, keeping the ranking's order otherwise: a
 * game of unknown length can't be planned, and one known only by title has no
 * reason to be on top.
 */
export function orderForLead(picks: PlayPick[]): PlayPick[] {
  const tier = (pick: PlayPick) => {
    if (!hasKnownFacts(pick)) return 2;
    return pick.signals.some(({ reason }) => reason.kind === "length-unknown") ? 1 : 0;
  };
  return [0, 1, 2].flatMap((wanted) => picks.filter((pick) => tier(pick) === wanted));
}

/**
 * Picks to show beside the lead, chosen to differ from it: a game to keep going
 * with, then the best of each other group, then whatever ranks next. The result
 * keeps the ranking's order.
 */
export function pickAlternatives(picks: PlayPick[], leadId: string, count = 3): PlayPick[] {
  const lead = picks.find((pick) => pick.id === leadId);
  const rest = picks.filter((pick) => pick.id !== leadId);
  const chosen = new Set<PlayPick>();
  const seen = new Set<PlayGroup>(lead ? [lead.group] : []);
  const byGroup = [...rest.filter((pick) => pick.group === "keep-going"), ...rest];
  for (const pick of byGroup) {
    if (chosen.size >= count) break;
    if (seen.has(pick.group)) continue;
    seen.add(pick.group);
    chosen.add(pick);
  }
  for (const pick of rest) {
    if (chosen.size >= count) break;
    chosen.add(pick);
  }
  return rest.filter((pick) => chosen.has(pick));
}

export * from "./suggestText";
