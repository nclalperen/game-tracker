import { allyChat } from "../desktop/allyBridge";
import { getOrCreateSession } from "./session";
import { rankCandidates, type CandidateRanking } from "./rankCandidates";
import {
  SYSTEM_COACH,
  SYSTEM_DEALS,
  SYSTEM_QA,
  FEWSHOT_RESULTS_ONLY,
  type CoachMode,
  type PlayCandidate,
  ZReply,
  type Reply,
  extractJsonCandidates,
} from "@tracker/core";

export type AISuggestOptions = {
  allowWeb?: boolean;
  mode?: CoachMode;
  timeboxMin?: number | null;
  mustTags?: string[];
  avoidTags?: string[];
  strictJson?: boolean;
};

export type CandidateFeatures = {
  remainingH: number | null;
  valuePerHour: number | null;
  recencyDays: number | null;
  installed: boolean;
};

export type AICandidate = {
  id: string;
  /** Shared by copies of one game. Not sent to the assistant. */
  gameId?: string | null;
  /** The saved plan, for the app's own ranking. Not sent to the assistant. */
  plan?: PlayCandidate["plan"];
  title: string;
  appid?: number;
  installed?: boolean;
  platform?: string;
  ttbMainH?: number | null;
  criticScore?: number | null;
  price?: number | null;
  currencyCode?: string | null;
  tags?: string[];
  services?: string[];
  status?: string;
  playtimeForeverMin?: number | null;
  lastPlayedAtISO?: string | null;
  discountPercent?: number | null;
  final?: number | null;
  initial?: number | null;
  saleEndISO?: string | null;
  valuePerHour?: number | null;
  wishlist?: boolean;
  features?: CandidateFeatures;
};

export type AIRanked = { id: string; rank: number; reason: string };

export type AIRankedResponse = {
  results: AIRanked[];
  charts?: Reply["charts"];
  notes?: string;
  warning?: string | null;
  rawText: string;
  parsed?: Reply | null;
};

const MAX_CANDIDATES = 50;
const FALLBACK_RESULTS = 10;

function resolveSystem(mode: CoachMode | undefined): string {
  switch (mode) {
    case "deals":
      return SYSTEM_DEALS;
    case "qa":
      return SYSTEM_QA;
    case "coach":
    default:
      return SYSTEM_COACH;
  }
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const numeric = Number.parseFloat(value.replace(/[^0-9.\-]+/g, ""));
    if (Number.isFinite(numeric)) return numeric;
  }
  return null;
}

type Lookup = {
  byId: Map<string, AICandidate>;
  byApp: Map<number, AICandidate>;
  byTitle: Map<string, AICandidate>;
};

function buildLookup(candidates: AICandidate[]): Lookup {
  const lookup: Lookup = { byId: new Map(), byApp: new Map(), byTitle: new Map() };
  // Candidates come best first, so the first copy of a title wins.
  for (const candidate of candidates) {
    lookup.byId.set(candidate.id, candidate);
    const appid = toNumber(candidate.appid);
    if (appid !== null && !lookup.byApp.has(appid)) lookup.byApp.set(appid, candidate);
    const title = candidate.title?.toLowerCase();
    if (title && !lookup.byTitle.has(title)) lookup.byTitle.set(title, candidate);
  }
  return lookup;
}

function findCandidate(entry: any, lookup: Lookup): AICandidate | undefined {
  if (!entry || typeof entry !== "object") return undefined;
  const appid = toNumber(entry.appid);
  const title = typeof entry.name === "string" ? entry.name : entry.title;
  return (
    (typeof entry.id === "string" ? lookup.byId.get(entry.id) : undefined) ??
    (appid !== null ? lookup.byApp.get(appid) : undefined) ??
    (typeof title === "string" ? lookup.byTitle.get(title.toLowerCase()) : undefined)
  );
}

/**
 * Keeps only games the app offered, so a reply can reorder and explain the
 * app's picks but cannot add a finished, abandoned or invented game.
 */
function keepOffered(entries: any[], lookup: Lookup, ranking: CandidateRanking): AIRanked[] {
  const seen = new Set<string>();
  const results: AIRanked[] = [];
  for (const entry of entries) {
    const candidate = findCandidate(entry, lookup);
    if (!candidate || seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    const given = typeof entry.reason === "string" ? entry.reason.trim() : "";
    results.push({
      id: candidate.id,
      rank: results.length + 1,
      reason: given || ranking.reasonById.get(candidate.id) || candidate.title,
    });
  }
  return results;
}

/** Fills a short list from the app's own ranking. */
function topUp(results: AIRanked[], ranking: CandidateRanking): AIRanked[] {
  const seen = new Set(results.map((result) => result.id));
  const filled = results.slice(0, FALLBACK_RESULTS);
  for (const candidate of ranking.ordered) {
    if (filled.length >= FALLBACK_RESULTS) break;
    if (seen.has(candidate.id)) continue;
    filled.push({
      id: candidate.id,
      rank: filled.length + 1,
      reason: ranking.reasonById.get(candidate.id) ?? candidate.title,
    });
  }
  return filled;
}

/** Reads the list out of replies that are JSON but not in the agreed shape. */
function readGameList(rawText: string): any[] {
  for (const json of extractJsonCandidates(rawText).reverse()) {
    try {
      const parsed = JSON.parse(json);
      const games = [parsed?.games, parsed, parsed?.results].find(Array.isArray);
      if (games?.length) return games;
      if (parsed && typeof parsed === "object" && ("appid" in parsed || "name" in parsed || "title" in parsed)) {
        return [parsed];
      }
    } catch {
      // Not JSON after all; try the next block.
    }
  }
  return [];
}

/**
 * Asks the assistant to explain or reorder the app's own ranking. The app picks
 * which games are offered, and its ranking stands whenever the reply is unusable.
 */
export async function rankWithAI(
  query: string,
  candidates: AICandidate[],
  opts: AISuggestOptions = {},
  sessionId?: string,
): Promise<AIRankedResponse> {
  const mode = opts.mode ?? "coach";
  const ranking = rankCandidates(candidates, { ...opts, mode });
  if (!ranking.ordered.length) {
    return {
      results: [],
      warning:
        mode === "deals"
          ? "Your wishlist is empty, so there are no deals to compare."
          : "Every game here is finished, abandoned or on your wishlist, so there is nothing to suggest.",
      rawText: "",
      parsed: null,
    };
  }

  const session = sessionId ?? getOrCreateSession();
  const lookup = buildLookup(ranking.ordered);
  const offered = ranking.ordered.slice(0, MAX_CANDIDATES).map(({ gameId: _gameId, plan: _plan, ...candidate }) => candidate);
  const strictQuery =
    `${query}\n\nReply ONLY with JSON in this exact schema: ` +
    '{"results":[{"id":"<id of a candidate>","rank":1,"reason":"<short>"}]}. No prose. No markdown. No code fences.';
  const ask = (text: string) =>
    allyChat(
      session,
      JSON.stringify({
        system: resolveSystem(mode),
        fewshot: FEWSHOT_RESULTS_ONLY.slice(0, 1),
        query: text,
        opts,
        candidates: offered,
      }),
      !!opts.allowWeb,
    );

  const parseReply = (input: string): Reply | null => {
    try {
      const result = ZReply.safeParse(JSON.parse(input));
      return result.success ? result.data : null;
    } catch {
      return null;
    }
  };
  const withNote = (warning: string | null) => [ranking.note, warning].filter(Boolean).join(" ") || null;
  const accept = (reply: Reply | null, rawText: string, warning: string | null): AIRankedResponse | null => {
    if (!reply) return null;
    const results = keepOffered([...reply.results].sort((a, b) => a.rank - b.rank), lookup, ranking);
    // In Q&A the notes can be the whole answer.
    if (!results.length && !(mode === "qa" && reply.notes)) return null;
    return { results, charts: reply.charts, notes: reply.notes, warning: withNote(warning), rawText, parsed: reply };
  };

  let rawText: string;
  try {
    rawText = await ask(opts.strictJson ? strictQuery : query);
  } catch (error) {
    return {
      results: topUp([], ranking),
      warning: withNote("No AI answered on this computer, so this is the app's own ranking."),
      rawText: error instanceof Error ? error.message : String(error),
      parsed: null,
    };
  }

  const direct = accept(parseReply(rawText), rawText, null);
  if (direct) return direct;

  for (const block of extractJsonCandidates(rawText)) {
    const repaired = accept(parseReply(block), rawText, null);
    if (repaired) return repaired;
  }

  const listed = keepOffered(readGameList(rawText), lookup, ranking);
  if (listed.length) {
    return {
      results: topUp(listed, ranking),
      warning: withNote("The AI only named some games, so the rest of the list is the app's own ranking."),
      rawText,
      parsed: null,
    };
  }

  if (opts.strictJson !== false) {
    try {
      const retryText = await ask(strictQuery);
      const retried = accept(parseReply(retryText), retryText, null);
      if (retried) return retried;
    } catch {
      // The first reply already arrived, so a failed retry only means no explanation.
    }
  }

  return {
    results: topUp([], ranking),
    warning: withNote("The AI's reply couldn't be used, so this is the app's own ranking."),
    rawText,
    parsed: null,
  };
}
