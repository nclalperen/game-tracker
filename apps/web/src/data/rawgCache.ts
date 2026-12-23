import { criticScoreOf, normalizeTitle } from "@tracker/core";
import {
  getRawgGameByTitleKey,
  isRawgGameStale,
  upsertRawgGame,
  type RawgGameCache,
} from "@/db";
import { getGame, searchByTitle } from "@/apis/rawg";
import { isVendorEnabled } from "@/state/vendorFlags";

const RATE_LIMIT_MS = 1000;
let nextAllowedAt = 0;

async function awaitBudget() {
  const now = Date.now();
  if (now < nextAllowedAt) {
    await new Promise((resolve) => setTimeout(resolve, nextAllowedAt - now));
  }
  nextAllowedAt = Date.now() + RATE_LIMIT_MS;
}

/**
 * RAWG's score from 1 to 100: the Metacritic score it knows, or else what its players say. They rate from 1 to 5;
 * `rating_top` is the rating most of them gave, not the highest one. Null without either. Rows saved by an older
 * version hold a wrong `aggregatedScore`, so work the score out with this instead of reading that.
 */
export function rawgScoreOf({ metacriticScore, rating }: Pick<RawgGameCache, "metacriticScore" | "rating">): number | null {
  return criticScoreOf(metacriticScore) ?? criticScoreOf((rating ?? 0) * 20);
}

/**
 * RAWG's whole answer about a game as a row to save, for everyone who asks. Its play time goes into `playtimeShown`:
 * the look-up saves `playtimeHours` with the game, so only the details write that one.
 */
export function mapRawgDetail(detail: any, fallbackTitle: string): RawgGameCache {
  const title = detail?.name ?? fallbackTitle;
  const titleKey = normalizeTitle(title) || title.toLowerCase();
  const genres =
    Array.isArray(detail?.genres) && detail.genres.length
      ? detail.genres.map((g: any) => g?.name).filter(Boolean)
      : [];
  const tags =
    Array.isArray(detail?.tags) && detail.tags.length
      ? detail.tags.map((t: any) => t?.name).filter(Boolean)
      : undefined;
  const platforms =
    Array.isArray(detail?.platforms) && detail.platforms.length
      ? detail.platforms
          .map((p: any) => p?.platform?.name)
          .filter(Boolean)
      : undefined;
  const stores =
    Array.isArray(detail?.stores) && detail.stores.length
      ? detail.stores
          .map((s: any) => ({
            id: s?.store?.id,
            name: s?.store?.name,
            // An empty address becomes null, so that the page makes one of the domain.
            url: s?.url || null,
            domain: s?.store?.domain ?? null,
          }))
          .filter((s: any) => s.id && s.name)
      : [];
  const metacriticScore = typeof detail?.metacritic === "number" ? detail.metacritic : null;
  const rating = typeof detail?.rating === "number" ? detail.rating : null;
  return {
    id: detail?.id,
    slug: detail?.slug ?? titleKey,
    title,
    titleKey,
    descriptionRaw: detail?.description || detail?.description_raw || "",
    backgroundImage: detail?.background_image ?? null,
    backgroundImageAdditional: detail?.background_image_additional ?? null,
    genres,
    tags,
    platforms,
    stores,
    developers: Array.isArray(detail?.developers) ? detail.developers.map((d: any) => d?.name).filter(Boolean) : [],
    publishers: Array.isArray(detail?.publishers) ? detail.publishers.map((p: any) => p?.name).filter(Boolean) : [],
    esrb: detail?.esrb_rating?.name ?? null,
    playtimeShown: typeof detail?.playtime === "number" ? detail.playtime : null,
    screenshotsCount: detail?.screenshots_count ?? null,
    metacriticScore,
    rating,
    ratingTop: typeof detail?.rating_top === "number" ? detail.rating_top : null,
    ratingsCount: typeof detail?.ratings_count === "number" ? detail.ratings_count : null,
    aggregatedScore: rawgScoreOf({ metacriticScore, rating }),
    rawgScore: typeof detail?.score === "number" ? detail.score : null,
    released: detail?.released ?? null,
    updatedAtISO: new Date().toISOString(),
  };
}

let warnedMissingKey = false;

export async function ensureRawgDetail(title: string): Promise<RawgGameCache | null> {
  const titleKey = normalizeTitle(title);
  if (!titleKey) return null;

  const cached = await getRawgGameByTitleKey(titleKey);
  if (cached && !isRawgGameStale(cached)) {
    return cached;
  }

  if (!isVendorEnabled("rawg")) {
    return cached ?? null;
  }

  try {
    await awaitBudget();
    const search = await searchByTitle(title, { precise: true, exact: true, pageSize: 5 });
    const results: any[] = Array.isArray(search?.results) ? search.results : [];
    const best = results[0];
    if (!best?.id) {
      return cached ?? null;
    }
    await awaitBudget();
    const detail = await getGame(best.id);
    if (!detail) return cached ?? null;
    // Kept under the title that was asked for and dated by RAWG's page, which decides when RAWG is asked again.
    const saved = await upsertRawgGame({
      ...mapRawgDetail(detail, title),
      titleKey,
      updatedAtISO: detail.updated || detail.updated_at || new Date().toISOString(),
    });
    // The look-up takes hours only from a row that was already there.
    return { ...saved, playtimeHours: undefined };
  } catch (err) {
    const msg = (err as Error)?.message || String(err);
    // Avoid spamming the console when the RAWG key is missing; warn once.
    if (msg.includes("RAWG API key") || msg.toLowerCase().includes("rawg") ) {
      if (!warnedMissingKey) {
        console.warn("RAWG detail lookup failed", msg);
        warnedMissingKey = true;
      }
    } else {
      console.warn("RAWG detail lookup failed", err);
    }
    return cached ?? null;
  }
}

export async function getCachedRawgDetail(title: string): Promise<RawgGameCache | null> {
  const titleKey = normalizeTitle(title);
  if (!titleKey) return null;
  const cached = await getRawgGameByTitleKey(titleKey);
  return cached ?? null;
}
