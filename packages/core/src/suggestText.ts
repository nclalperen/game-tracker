import { splitIntoSittings } from "./finishPlanner";
import type { LeftOut, LeftOutWhy, PlayGroup, PlayPick, PlayReason, SignalKey } from "./suggest";

/** English wording for the ranker's structured reasons. */
const GOOD_CRITIC_SCORE = 80;

export const PLAY_GROUP_LABELS: Record<PlayGroup, string> = {
  "keep-going": "Keep going",
  "pick-back-up": "Pick it back up",
  "start-fresh": "Start fresh",
  "play-again": "Play again",
};

export function formatMinutes(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  if (total < 60) return `${total} min`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/** Game lengths are estimates, so round them to what a person would say. */
export function formatHours(hours: number): string {
  if (hours < 1) return formatMinutes(Math.max(5, Math.round((hours * 60) / 5) * 5));
  return hours >= 10 ? `${Math.round(hours)} h` : `${Math.round(hours * 2) / 2} h`;
}

export function formatDaysAgo(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  if (days < 365) return `${Math.round(days / 30)} months ago`;
  return days < 730 ? "over a year ago" : `${Math.floor(days / 365)} years ago`;
}

function formatSittings({ hoursLeft, sittings, sittingMinutes }: Extract<PlayReason, { kind: "time-left" }>): string {
  if (sittings === 1) return "one sitting";
  const time = formatMinutes(sittingMinutes);
  const lengths = splitIntoSittings(Math.round(hoursLeft * 60), sittingMinutes);
  const shorter = lengths.filter((minutes) => minutes < sittingMinutes).length;
  if (shorter === sittings) return `${sittings} sittings of up to ${time}`;
  return `${sittings} sittings of ${time}${describeShorter(shorter)}`;
}

/** The leftover makes the last sitting shorter, or the last two when it is shared between them. */
function describeShorter(count: number): string {
  if (count === 0) return "";
  return count === 1 ? ", the last one shorter" : ", the last two shorter";
}

/** Sums up the sittings that follow the ones on screen, or null when there are none. */
export function describeMoreSittings(minutes: number[]): string | null {
  if (!minutes.length) return null;
  const [first] = minutes;
  if (minutes.length === 1) return `Then one more of ${formatMinutes(first)}.`;
  const count = `Then ${minutes.length} more`;
  const different = minutes.findIndex((value) => value !== first);
  const rest = different === -1 ? [] : minutes.slice(different);
  if (rest.length > 2 || rest.some((value) => value >= first)) return `${count}.`;
  return `${count} of ${formatMinutes(first)}${describeShorter(rest.length)}.`;
}

/** One short fact, for a scoring breakdown. */
export function describeReason(reason: PlayReason): string {
  switch (reason.kind) {
    case "last-played":
      return `Last played ${formatDaysAgo(reason.daysAgo)}`;
    case "started":
      return "Started, date unknown";
    case "not-started":
      return "Not started yet";
    case "finished":
      return reason.certain ? "Finished before" : "Probably finished before";
    case "time-left":
      return `${formatHours(reason.hoursLeft)} to go, ${formatSittings(reason)}`;
    case "plan-done":
      return "Every planned sitting is done";
    case "past-usual-length":
      return `Played ${formatHours(reason.playedHours)}, usually takes ${formatHours(reason.hoursToBeat)}`;
    case "length-unknown":
      return "Length unknown, counted as average";
    case "critic-score":
      return `Critic score ${Math.round(reason.score)}`;
    case "critic-score-unknown":
      return "No critic score, counted as average";
    case "installed":
      return "Installed";
    case "not-installed":
      return "Needs a download";
    case "install-unknown":
      return "Not known if it's installed";
  }
}

/** The reason for a pick, in one to three short sentences. */
export function describePick(pick: PlayPick): string {
  const reasons = {} as Record<SignalKey, PlayReason>;
  for (const signal of pick.signals) reasons[signal.key] = signal.reason;
  const { progress, length, critics, installed } = reasons;

  const opening =
    progress.kind === "last-played"
      ? `You played it ${formatDaysAgo(progress.daysAgo)}`
      : progress.kind === "started"
        ? "You've started it"
        : progress.kind === "finished"
          ? progress.certain
            ? "You've finished it before"
            : "You've probably finished it before"
          : "You haven't started it";

  const sentences: string[] = [];
  if (length.kind === "time-left") {
    const time = `about ${formatHours(length.hoursLeft)}`;
    const split = formatSittings(length);
    sentences.push(
      progress.kind === "not-started"
        ? `${opening}. It takes ${time}: ${split}.`
        : progress.kind === "finished"
          ? `${opening}. A replay takes ${time}: ${split}.`
          : `${opening} and have ${time} left: ${split}.`,
    );
  } else if (length.kind === "plan-done") {
    sentences.push(`${opening}. You've done every sitting you planned.`);
  } else if (length.kind === "past-usual-length") {
    const usual = `it usually takes ${formatHours(length.hoursToBeat)} and you've played ${formatHours(length.playedHours)}`;
    sentences.push(`${opening}. You're past its usual length: ${usual}.`);
  } else {
    sentences.push(`${opening}. There's no length on record, so we can't tell how long it takes.`);
  }

  const isInstalled = installed.kind === "installed";
  if (critics.kind === "critic-score" && critics.score >= GOOD_CRITIC_SCORE) {
    const score = Math.round(critics.score);
    sentences.push(isInstalled ? `Critics gave it ${score}, and it's already installed.` : `Critics gave it ${score}.`);
  } else if (isInstalled) {
    sentences.push("It's already installed.");
  }
  return sentences.join(" ");
}

const LEFT_OUT_WORDS: Partial<Record<LeftOutWhy, string>> = {
  finished: "finished",
  "probably-finished": "probably finished",
  abandoned: "abandoned",
};
const MAX_TITLES_PER_REASON = 3;

/**
 * Names the games held back until the person asks for them, or counts them when
 * there are many. Wishlist, skipped and filtered games are not mentioned.
 */
export function describeLeftOut(leftOut: LeftOut[], titleOf: (id: string) => string): string | null {
  const parts: string[] = [];
  for (const [why, word] of Object.entries(LEFT_OUT_WORDS)) {
    const games = leftOut.filter((entry) => entry.why === why);
    if (!games.length) continue;
    if (games.length > MAX_TITLES_PER_REASON) parts.push(`${games.length} ${word} games`);
    else parts.push(...games.map((entry) => `${titleOf(entry.id)} (${word})`));
  }
  return parts.length ? `Left out unless you ask: ${parts.join(", ")}.` : null;
}
