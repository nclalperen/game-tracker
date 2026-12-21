import { computeFeatures } from "@tracker/core";
import type { CoachMode, PlayCandidate } from "@tracker/core";
import { type DealView } from "@/db";
import { listDealViews } from "@/deals/derive";
import type { AICandidate } from "./aiClient";
import type { LibraryGame, PlayLibrary } from "./playNext";

function mapLibraryGame(candidate: PlayCandidate, game: LibraryGame): AICandidate {
  const { identity, item } = game;
  const base = {
    id: candidate.id,
    title: game.title,
    appid: identity?.appid,
    installed: candidate.installed === true,
    platform: identity?.platform,
    ttbMainH: candidate.hoursToBeat ?? null,
    criticScore: candidate.criticScore ?? null,
    price: item.priceTRY ?? null,
    currencyCode: item.currencyCode ?? null,
    tags: candidate.tags ?? [],
    services: item.services ?? [],
    status: item.status,
    playtimeForeverMin: candidate.playedMinutes ?? null,
    lastPlayedAtISO: candidate.lastPlayedISO ?? null,
  };
  return { ...base, gameId: candidate.gameId, plan: candidate.plan, features: computeFeatures(base) };
}

/** Deals store prices in minor units (cents, kuruş); everything here uses whole units. */
function toMajor(minor: number | null | undefined): number | null {
  return minor == null ? null : minor / 100;
}

function mapDealView(view: DealView): AICandidate {
  const base = {
    id: `deal:${view.appid}`,
    title: view.title,
    appid: view.appid,
    installed: view.installed,
    platform: "PC",
    ttbMainH: view.ttbMainH ?? null,
    criticScore: view.criticScore ?? null,
    price: toMajor(view.priceFinal),
    currencyCode: view.currency ?? null,
    tags: [],
    services: [],
    status: "wishlist",
    playtimeForeverMin: null,
    lastPlayedAtISO: null,
  };
  return {
    ...base,
    discountPercent: view.discountPercent ?? null,
    final: toMajor(view.priceFinal),
    initial: toMajor(view.priceInitial),
    saleEndISO: view.saleEndISO ?? null,
    valuePerHour: view.valuePerHour ?? null,
    wishlist: view.wishlist,
    features: computeFeatures(base),
  };
}

/** What the assistant is told about: wishlist deals, or the whole library. */
export async function buildCandidates(mode: CoachMode, library: PlayLibrary): Promise<AICandidate[]> {
  if (mode === "deals") {
    const views = await listDealViews();
    return views.map(mapDealView);
  }
  return library.candidates.flatMap((candidate) => {
    const game = library.gameById.get(candidate.id);
    return game ? [mapLibraryGame(candidate, game)] : [];
  });
}
