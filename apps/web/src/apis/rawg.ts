import { getRawgKey, MissingKeyError } from "@/state/apiKeys";
import { isVendorEnabled } from "@/state/vendorFlags";

const BASE_URL = "https://api.rawg.io/api";
const DEFAULT_TTL_MS = 30 * 60 * 1000; // 30 minutes
const LIST_TTL_MS = 60 * 60 * 1000; // 1 hour
const SUGGESTED_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const REQUEST_INTERVAL_MS = 1000; // 1 req / sec

/** RAWG turned the saved key away, for example one an older version saved without checking it. */
export class RefusedRawgKeyError extends Error {
  constructor() {
    super("RAWG didn't accept your key. Check it in Settings, under Keys and data.");
    this.name = "RefusedRawgKeyError";
  }
}

type CacheEntry<T> = { value: T; expires: number };

type Bucket = "search" | "detail" | "screenshots" | "movies" | "list" | "suggested";

const caches: Record<Bucket, Map<string, CacheEntry<unknown>>> = {
  search: new Map(),
  detail: new Map(),
  screenshots: new Map(),
  movies: new Map(),
  list: new Map(),
  suggested: new Map(),
};

const BUCKET_TTLS: Partial<Record<Bucket, number>> = {
  list: LIST_TTL_MS,
  suggested: SUGGESTED_TTL_MS,
};

let lastRequestTime = 0;

function buildKey(path: string, params: URLSearchParams): string {
  return `${path}?${params.toString()}`;
}

async function applyRateLimit(): Promise<void> {
  const now = Date.now();
  const wait = Math.max(0, REQUEST_INTERVAL_MS - (now - lastRequestTime));
  if (wait > 0) {
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  lastRequestTime = Date.now();
}

async function fetchJson<T>(
  path: string,
  params: Record<string, string | number | boolean | undefined>,
  bucket: Bucket,
  ttlOverrideMs?: number,
): Promise<T> {
  if (!isVendorEnabled("rawg")) {
    throw new Error("RAWG integration disabled in Settings.");
  }
  const apiKey = await getRawgKey();
  if (!apiKey) {
    throw new MissingKeyError("rawg");
  }

  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    searchParams.set(key, String(value));
  }

  const cacheKey = buildKey(path, searchParams);
  const bucketCache = caches[bucket];
  const now = Date.now();
  const cached = bucketCache.get(cacheKey);
  const ttl = ttlOverrideMs ?? BUCKET_TTLS[bucket] ?? DEFAULT_TTL_MS;
  if (cached && cached.expires > now) {
    return cached.value as T;
  }

  searchParams.set("key", apiKey);
  const url = `${BASE_URL}${path}?${searchParams.toString()}`;
  await applyRateLimit();
  let resp: Response;
  try {
    resp = await fetch(url, { cache: "no-store" });
  } catch (error) {
    // The page can't read a refusal, so ask about the key itself before blaming the connection.
    if ((await checkRawgKey(apiKey)) === "rejected") throw new RefusedRawgKeyError();
    throw error;
  }
  if (resp.status === 401) throw new RefusedRawgKeyError();
  if (!resp.ok) {
    throw new Error(`RAWG request failed (${resp.status})`);
  }
  const json = (await resp.json()) as T;
  bucketCache.set(cacheKey, { value: json, expires: now + ttl });
  return json;
}

/**
 * RAWG's 401 has no CORS header, so the page sees a refusal as a failed request, just like being
 * offline. It is a refusal when the same request does get an answer and RAWG's start page, which
 * needs no key and can be read, says that RAWG is working.
 */
async function answersButHidesIt(url: string): Promise<boolean> {
  try {
    const [, start] = await Promise.all([
      fetch(url, { cache: "no-store", mode: "no-cors" }),
      fetch(`${BASE_URL}/`, { cache: "no-store" }),
    ]);
    return start.ok;
  } catch {
    return false;
  }
}

/** Ask RAWG whether it accepts a key. "unknown" means RAWG could not be reached. */
export async function checkRawgKey(key: string): Promise<"accepted" | "rejected" | "unknown"> {
  const url = `${BASE_URL}/games?${new URLSearchParams({ page_size: "1", key })}`;
  try {
    const resp = await fetch(url, { cache: "no-store" });
    if (resp.ok) return "accepted";
    return resp.status === 401 ? "rejected" : "unknown";
  } catch {
    return (await answersButHidesIt(url)) ? "rejected" : "unknown";
  }
}

export async function searchByTitle(
  query: string,
  opts?: { exact?: boolean; precise?: boolean; pageSize?: number },
): Promise<any> {
  const params = {
    search: query,
    search_exact: opts?.exact ? "true" : undefined,
    search_precise: opts?.precise ? "true" : undefined,
    page_size: opts?.pageSize ?? 20,
  } as Record<string, string | number | boolean | undefined>;
  return fetchJson("/games", params, "search");
}

export async function getGame(idOrSlug: string | number): Promise<any> {
  const path = typeof idOrSlug === "number" ? `/games/${idOrSlug}` : `/games/${encodeURIComponent(idOrSlug)}`;
  return fetchJson(path, {}, "detail");
}

export async function getScreenshots(id: number, pageSize = 8): Promise<any> {
  return fetchJson(`/games/${id}/screenshots`, { page_size: pageSize }, "screenshots");
}

export async function getMovies(id: number): Promise<any> {
  return fetchJson(`/games/${id}/movies`, {}, "movies");
}

export async function listGames(params: Record<string, string | number | boolean | undefined>): Promise<any> {
  return fetchJson("/games", params, "list", LIST_TTL_MS);
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export async function listTrending(page = 1): Promise<any> {
  const now = new Date();
  const to = formatDate(now);
  const from = formatDate(new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000));
  return fetchJson(
    "/games",
    {
      ordering: "-added",
      dates: `${from},${to}`,
      page,
      page_size: 20,
    },
    "list",
    LIST_TTL_MS,
  );
}

export async function listUpcoming(page = 1): Promise<any> {
  const now = new Date();
  const from = formatDate(now);
  const to = formatDate(new Date(now.getTime() + 180 * 24 * 60 * 60 * 1000));
  return fetchJson(
    "/games",
    {
      ordering: "-added",
      dates: `${from},${to}`,
      page,
      page_size: 20,
    },
    "list",
    LIST_TTL_MS,
  );
}

export async function listNewReleases(page = 1): Promise<any> {
  const now = new Date();
  const to = formatDate(now);
  const from = formatDate(new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000));
  return fetchJson(
    "/games",
    {
      ordering: "-released",
      dates: `${from},${to}`,
      page,
      page_size: 20,
    },
    "list",
    LIST_TTL_MS,
  );
}

export async function getSuggested(id: number, page = 1): Promise<any> {
  return fetchJson(`/games/${id}/suggested`, { page, page_size: 20 }, "suggested", SUGGESTED_TTL_MS);
}

export function clearRawgApiCache(): void {
  (Object.values(caches) as Array<Map<string, CacheEntry<unknown>>>).forEach((bucket) => bucket.clear());
}
