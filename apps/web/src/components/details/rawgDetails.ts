import { normalizeTitle, type Identity } from "@tracker/core";
import {
  db,
  getRawgGame,
  getRawgGameByTitleKey,
  isRawgGameStale,
  isRawgMediaStale,
  upsertRawgGame,
  type RawgGameCache,
  type RawgMovie,
  type RawgScreenshot,
} from "@/db";
import { getGame, getMovies, getScreenshots, RefusedRawgKeyError, searchByTitle } from "@/apis/rawg";
import { isMissingKeyError } from "@/state/apiKeys";
import type { RawgStatus } from "./types";

type RequestTask<T> = () => Promise<T>;

let requestQueue: Promise<void> = Promise.resolve();
let lastRequestAt = 0;

function scheduleRawg<T>(task: RequestTask<T>): Promise<T> {
  const run = async () => {
    const now = Date.now();
    const wait = Math.max(0, lastRequestAt + 1000 - now);
    if (wait > 0) {
      await new Promise((resolve) => window.setTimeout(resolve, wait));
    }
    const result = await task();
    lastRequestAt = Date.now();
    return result;
  };

  const next = requestQueue.then(run, run);
  requestQueue = next.then(
    () => {},
    () => {},
  );
  return next;
}

/** The RAWG entry saved on this device, however old. Never uses the network. */
export async function readCachedRawg(identity: Identity): Promise<RawgGameCache | null> {
  const titleKey = normalizeTitle(identity.title ?? "");
  const byTitle = titleKey ? await getRawgGameByTitleKey(titleKey) : undefined;
  if (byTitle) return byTitle;
  if (!identity.rawgId) return null;
  return (await getRawgGame(identity.rawgId)) ?? null;
}

async function linkIdentity(identity: Identity, rawg: RawgGameCache): Promise<void> {
  if (identity.rawgId === rawg.id) return;
  await db.identities.update(identity.id, { rawgId: rawg.id, rawgSlug: rawg.slug } as Partial<Identity>);
}

async function lookUp(identity: Identity): Promise<RawgGameCache | null> {
  const attempts: Array<{ precise?: boolean; exact?: boolean }> = [
    { precise: true, exact: true },
    { precise: true },
    {},
  ];

  let bestResult: any | null = null;
  for (const attempt of attempts) {
    const search = await scheduleRawg(() =>
      searchByTitle(identity.title ?? "", {
        precise: attempt.precise,
        exact: attempt.exact,
        pageSize: 5,
      }),
    );
    const results: any[] = Array.isArray(search?.results) ? search.results : [];
    if (results.length > 0) {
      bestResult = results[0];
      break;
    }
  }
  if (!bestResult?.id) return null;

  const detail = await scheduleRawg(() => getGame(bestResult.id));
  const cacheEntry = mapRawgDetail(detail, identity.title ?? "");
  await upsertRawgGame(cacheEntry);
  return cacheEntry;
}

export type RawgResult = { rawg: RawgGameCache | null; status: RawgStatus };

/**
 * Looks the game up on RAWG and keeps whatever is already saved when that fails.
 * It never throws: RAWG is an extra, so the caller only gets a status to show.
 */
export async function loadRawg(identity: Identity, opts: { media: boolean }): Promise<RawgResult> {
  let rawg = await readCachedRawg(identity);
  try {
    if (!rawg || isRawgGameStale(rawg)) {
      rawg = (await lookUp(identity)) ?? rawg;
    }
    if (!rawg) return { rawg: null, status: "not-found" };
    await linkIdentity(identity, rawg);
    if (opts.media) rawg = await ensureMedia(rawg);
    return { rawg, status: "ready" };
  } catch (error) {
    if (error instanceof RefusedRawgKeyError) return { rawg, status: "key-refused" };
    return { rawg, status: isMissingKeyError(error, "rawg") ? "needs-key" : "failed" };
  }
}

function mapRawgDetail(detail: any, fallbackTitle: string): RawgGameCache {
  const title = detail?.name ?? fallbackTitle;
  const titleKey = normalizeTitle(title) ?? title.toLowerCase();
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
            url: s?.url,
            domain: s?.store?.domain ?? null,
          }))
          .filter((s: any) => s.id && s.name)
      : [];
  return {
    id: detail?.id,
    slug: detail?.slug ?? titleKey,
    title,
    titleKey,
    descriptionRaw: detail?.description ?? detail?.description_raw ?? "",
    backgroundImage: detail?.background_image ?? null,
    backgroundImageAdditional: detail?.background_image_additional ?? null,
    genres,
    tags,
    platforms,
    stores,
    developers: Array.isArray(detail?.developers) ? detail.developers.map((d: any) => d?.name).filter(Boolean) : [],
    publishers: Array.isArray(detail?.publishers) ? detail.publishers.map((p: any) => p?.name).filter(Boolean) : [],
    esrb: detail?.esrb_rating?.name ?? null,
    playtimeHours: typeof detail?.playtime === "number" ? detail.playtime : null,
    screenshotsCount: detail?.screenshots_count ?? null,
    metacriticScore: typeof detail?.metacritic === "number" ? detail.metacritic : null,
    rating: typeof detail?.rating === "number" ? detail.rating : null,
    ratingTop: typeof detail?.rating_top === "number" ? detail.rating_top : null,
    ratingsCount: typeof detail?.ratings_count === "number" ? detail.ratings_count : null,
    aggregatedScore:
      typeof detail?.metacritic === "number"
        ? Math.round(detail.metacritic)
        : typeof detail?.rating === "number" && typeof detail?.rating_top === "number" && detail.rating_top > 0
          ? Math.round((detail.rating / detail.rating_top) * 100)
          : null,
    rawgScore: typeof detail?.score === "number" ? detail.score : null,
    released: detail?.released ?? null,
    updatedAtISO: new Date().toISOString(),
  };
}

async function ensureMedia(rawg: RawgGameCache): Promise<RawgGameCache> {
  if (rawg.screenshots && rawg.movies && !isRawgMediaStale(rawg)) {
    return rawg;
  }
  const [screenshotsResp, moviesResp] = await Promise.all([
    scheduleRawg(() => getScreenshots(rawg.id)),
    scheduleRawg(() => getMovies(rawg.id)),
  ]);
  const screenshots: RawgScreenshot[] = Array.isArray(screenshotsResp?.results)
    ? screenshotsResp.results
        .map((shot: any) => ({
          id: shot?.id,
          image: shot?.image,
          width: shot?.width,
          height: shot?.height,
        }))
        .filter((shot: RawgScreenshot) => Boolean(shot.id && shot.image))
    : [];
  const movies: RawgMovie[] = Array.isArray(moviesResp?.results)
    ? moviesResp.results
        .map((movie: any) => ({
          id: movie?.id,
          name: movie?.name ?? "Trailer",
          preview: movie?.preview ?? null,
          data: movie?.data,
        }))
        .filter((movie: RawgMovie) => Boolean(movie.id))
    : [];

  const merged: RawgGameCache = {
    ...rawg,
    screenshots,
    movies,
    mediaUpdatedAtISO: new Date().toISOString(),
  };
  await upsertRawgGame(merged);
  return merged;
}
