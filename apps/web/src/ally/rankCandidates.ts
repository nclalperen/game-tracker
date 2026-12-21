import {
  describePick,
  orderForLead,
  rankDeals,
  rankPlayNext,
  type CoachMode,
  type DealReason,
  type PlayCandidate,
} from "@tracker/core";
import { formatCurrencySymbol } from "@/utils/currency";
import type { AICandidate } from "./aiClient";

export type CandidateRanking = {
  /** Best first. In coach mode, games that should not be suggested are absent. */
  ordered: AICandidate[];
  reasonById: Map<string, string>;
  /** Set when the filters matched nothing and were dropped. */
  note: string | null;
};

type CandidateRankingOptions = {
  mode?: CoachMode;
  timeboxMin?: number | null;
  mustTags?: string[];
  avoidTags?: string[];
  now?: number;
};

function toPlayCandidate(candidate: AICandidate): PlayCandidate {
  return {
    id: candidate.id,
    gameId: candidate.gameId,
    title: candidate.title,
    status: candidate.status,
    playedMinutes: candidate.playtimeForeverMin,
    lastPlayedISO: candidate.lastPlayedAtISO,
    hoursToBeat: candidate.ttbMainH,
    criticScore: candidate.criticScore,
    // The library only records games found on disk, so "no" means "not known".
    installed: candidate.installed ? true : null,
    tags: candidate.tags,
    plan: candidate.plan,
  };
}

function describeDeal(reasons: DealReason[]): string {
  const parts = reasons.map((reason) => {
    switch (reason.kind) {
      case "discount":
        return `${Math.round(reason.percent)}% off`;
      case "price-per-hour":
        return `${formatCurrencySymbol(reason.currency) ?? ""} ${reason.amount.toFixed(2)} per hour of play`.trim();
      case "critic-score":
        return `critic score ${Math.round(reason.score)}`;
      case "sale-ends":
        return reason.days <= 1 ? "sale ends within a day" : `sale ends in ${reason.days} days`;
    }
  });
  if (!parts.length) return "On your wishlist, with no price or score on record.";
  const text = parts.join(", ");
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}

/** The app's own ranking. Works offline and never needs the assistant. */
export function rankCandidates(candidates: AICandidate[], options: CandidateRankingOptions = {}): CandidateRanking {
  const now = options.now ?? Date.now();
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate] as const));
  const lookUp = (ids: string[]) => ids.map((id) => byId.get(id)).filter((c): c is AICandidate => c != null);

  if (options.mode === "deals") {
    const picks = rankDeals(
      candidates.map((c) => ({
        id: c.id,
        title: c.title,
        discountPercent: c.discountPercent,
        valuePerHour: c.valuePerHour,
        currency: c.currencyCode,
        criticScore: c.criticScore,
        installed: c.installed,
        wishlist: c.wishlist,
        saleEndISO: c.saleEndISO,
      })),
      { now },
    );
    return {
      ordered: lookUp(picks.map((pick) => pick.id)),
      reasonById: new Map(picks.map((pick) => [pick.id, describeDeal(pick.reasons)])),
      note: null,
    };
  }

  const games = candidates.map(toPlayCandidate);
  // Questions can be about any game, so nothing is held back in Q&A.
  const everything = options.mode === "qa";
  const base = {
    now,
    sittingMinutes: options.timeboxMin,
    includeFinished: everything,
    includeAbandoned: everything,
  };
  let note: string | null = null;
  let result = rankPlayNext(games, { ...base, mustTags: options.mustTags, avoidTags: options.avoidTags });
  if (!result.picks.length && (options.mustTags?.length || options.avoidTags?.length)) {
    result = rankPlayNext(games, base);
    if (result.picks.length) note = "No game matched those tags, so they were ignored.";
  }

  const ids = orderForLead(result.picks).map((pick) => pick.id);
  if (everything) ids.push(...result.leftOut.map((entry) => entry.id));
  return {
    ordered: lookUp(ids),
    reasonById: new Map(result.picks.map((pick) => [pick.id, describePick(pick)])),
    note,
  };
}
