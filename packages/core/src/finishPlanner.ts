export type PlannerSession = { durationMs?: number | null };

export type PlannerStep = {
  minutes: number;
  dateSuggestion?: string;
};

export type PlannerResult = {
  steps: PlannerStep[];
  totalMinutes: number;
};

export type PlannerOptions = {
  /** Start of the plan, in epoch milliseconds. Defaults to the current time. */
  now?: number;
  /** How many sittings to suggest per week. Defaults to one every second day. */
  sessionsPerWeek?: number;
};

export const DEFAULT_SITTING_MINUTES = 60;
export const MIN_SITTING_MINUTES = 20;
export const MAX_SITTING_MINUTES = 180;
/** A last sitting shorter than this isn't worth sitting down for. */
const MIN_LAST_SITTING_MINUTES = 15;
/** Plans saved by older versions can hold sittings longer than this; new ones never do. */
export const MARATHON_MINUTES = 210;

const MINUTES_PER_HOUR = 60;
const DEFAULT_DAYS_BETWEEN = 2;
/** Guard against bad length data; 1,000 sittings is already years of play. */
const MAX_STEPS = 1000;

export function modalSessionMinutes(sessions: PlannerSession[]): number {
  if (!Array.isArray(sessions) || sessions.length === 0) {
    return 0;
  }

  const durations = sessions
    .map((session) => session?.durationMs ?? null)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0)
    .map((value) => {
      const minutes = Math.round(value / 60000);
      return Math.max(1, minutes);
    });

  if (!durations.length) {
    return 0;
  }

  durations.sort((a, b) => a - b);
  const mid = Math.floor(durations.length / 2);

  if (durations.length % 2 !== 0) {
    return durations[mid];
  }

  return Math.round((durations[mid - 1] + durations[mid]) / 2);
}

/**
 * Turns a person's usual session into a length worth planning around: an hour
 * when nothing is recorded, and never a stub or a marathon.
 */
export function sittingMinutes(modalMinutes?: number | null): number {
  if (modalMinutes == null || !Number.isFinite(modalMinutes) || modalMinutes <= 0) {
    return DEFAULT_SITTING_MINUTES;
  }
  return Math.min(MAX_SITTING_MINUTES, Math.max(MIN_SITTING_MINUTES, Math.round(modalMinutes)));
}

/**
 * Splits the time left into sittings of one length, with what is left over as a
 * shorter last one. A leftover of a few minutes takes some from the sitting before
 * it, so the number of sittings stays the same and none is longer than asked for.
 */
export function splitIntoSittings(totalMinutes: number, sitting: number): number[] {
  if (!(totalMinutes > 0) || !(sitting > 0)) return [];
  const full = Math.floor(totalMinutes / sitting);
  if (full === 0) return [totalMinutes];

  const sittings = new Array<number>(Math.min(full, MAX_STEPS)).fill(sitting);
  if (full >= MAX_STEPS) return sittings;

  const leftover = totalMinutes - full * sitting;
  if (leftover >= MIN_LAST_SITTING_MINUTES) {
    sittings.push(leftover);
  } else if (leftover > 0) {
    const lastTwo = sitting + leftover;
    const last = Math.min(MIN_LAST_SITTING_MINUTES, Math.floor(lastTwo / 2));
    sittings.splice(-1, 1, lastTwo - last, last);
  }
  return sittings;
}

function suggestedDate(start: number, index: number, daysBetween: number): string {
  // Step by calendar day so the local time of day survives clock changes.
  const date = new Date(start);
  date.setDate(date.getDate() + Math.round(index * daysBetween));
  return date.toISOString();
}

/**
 * Plans the rest of a game in sittings of the person's usual length. Long games
 * get more sittings, not longer ones.
 */
export function planSessions(
  remainingHours: number,
  modalMinutes: number,
  options: PlannerOptions = {},
): PlannerResult {
  if (!Number.isFinite(remainingHours) || remainingHours <= 0) {
    return { steps: [], totalMinutes: 0 };
  }

  const totalMinutes = Math.max(Math.round(remainingHours * MINUTES_PER_HOUR), 1);
  const start = options.now ?? Date.now();
  const perWeek = options.sessionsPerWeek;
  const daysBetween =
    perWeek != null && Number.isFinite(perWeek) && perWeek > 0 ? 7 / perWeek : DEFAULT_DAYS_BETWEEN;

  const steps = splitIntoSittings(totalMinutes, sittingMinutes(modalMinutes)).map((minutes, index) => ({
    minutes,
    dateSuggestion: suggestedDate(start, index, daysBetween),
  }));

  return { steps, totalMinutes };
}
