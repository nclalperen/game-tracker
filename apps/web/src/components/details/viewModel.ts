import { playTimeOf, type Identity, type LibraryItem } from "@tracker/core";
import type { RawgGameCache } from "@/db";
import { rawgScoreOf } from "@/data/rawgCache";
import { sanitizeHtml } from "@/utils/sanitizeHtml";
import type { GameDetailsData, RawgStatus, SteamExtras } from "./types";

function computeCover(identity: Identity, rawg: RawgGameCache | null): { coverUrl: string | null; alt: string } {
  if (identity.appid) {
    return {
      coverUrl: `https://cdn.akamai.steamstatic.com/steam/apps/${identity.appid}/library_600x900.jpg`,
      alt: `${identity.title} cover art`,
    };
  }
  if (rawg?.backgroundImage) {
    return { coverUrl: rawg.backgroundImage, alt: `${rawg.title} artwork` };
  }
  if (identity.igdbCoverId) {
    return {
      coverUrl: `https://images.igdb.com/igdb/image/upload/t_cover_big/${identity.igdbCoverId}.jpg`,
      alt: `${identity.title} cover art`,
    };
  }
  return { coverUrl: null, alt: `${identity.title} cover placeholder` };
}

function pickFirstNumber(values: Array<number | null | undefined>): number | null {
  for (const value of values) {
    if (value != null && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

/**
 * Names where the hours to beat come from. Lookups always leave a source, so without one they are the
 * person's own. Only the sample games bring hours that are neither, and those get no name.
 */
function describeTtbSource(identityId: string, source: Identity["ttbSource"] | null): string | null {
  if (!source && identityId.startsWith("sample-")) return null;
  if (!source || source === "manual") return "Your own";
  if (source === "rawg") return "RAWG";
  // "html" is a time read from the HowLongToBeat page.
  if (source === "html" || source.startsWith("hltb")) return "HLTB";
  return source.toUpperCase();
}

export type DetailsSources = {
  identity: Identity;
  libraryItems: LibraryItem[];
  rawg: RawgGameCache | null;
  rawgStatus: RawgStatus;
  steam: SteamExtras;
};

export type VendorFlags = { rawgEnabled: boolean; metacriticEnabled: boolean };

/** Turns what is known so far into what the page shows. Any online source may be missing. */
export function buildViewModel(sources: DetailsSources, flags: VendorFlags): GameDetailsData {
  const { identity, libraryItems, steam: steamExtras } = sources;
  const rawg = flags.rawgEnabled ? sources.rawg : null;
  const sanitizedDescription = sanitizeHtml(rawg?.descriptionRaw ?? "");
  const backgroundImage = rawg?.backgroundImage ?? rawg?.backgroundImageAdditional ?? null;
  const { coverUrl, alt: coverAlt } = computeCover(identity, rawg);

  const primaryItem = libraryItems[0] ?? null;
  const ocScore = pickFirstNumber([identity.ocScore, primaryItem?.ocScore]);
  const mcScoreRaw = pickFirstNumber([identity.mcScore, primaryItem?.mcScore]);
  const mcScore = flags.metacriticEnabled ? mcScoreRaw : null;
  const rawgScore = rawg ? rawgScoreOf(rawg) : null;

  const criticBadge =
    mcScore != null
      ? {
          value: mcScore,
          source: "metacritic" as const,
          label: "MC",
          aria: `Metacritic score ${mcScore}`,
        }
      : ocScore != null
        ? {
            value: ocScore,
            source: "opencritic" as const,
            label: "OC",
            aria: `OpenCritic score ${ocScore}`,
          }
        : rawgScore != null
          ? {
              value: rawgScore,
              source: "rawg" as const,
              label: "RAWG",
              aria: `RAWG rating ${rawgScore}`,
            }
          : undefined;

  const criticSources: GameDetailsData["criticSources"] = [
    { source: "Metacritic", value: mcScore },
    { source: "OpenCritic", value: ocScore },
    { source: "RAWG", value: rawgScore },
  ];

  const identityTtb = identity.ttbMedianMainH ?? null;
  const libraryTtb = pickFirstNumber(libraryItems.map((item) => item.ttbMedianMainH ?? null));
  const rawgTtb = flags.rawgEnabled ? playTimeOf(rawg?.playtimeShown ?? rawg?.playtimeHours) : null;

  let ttbValue: number | null = null;
  let ttbSourceLabel: string | null = null;

  if (identityTtb != null) {
    ttbValue = identityTtb;
    ttbSourceLabel = describeTtbSource(identity.id, identity.ttbSource ?? null);
  } else if (libraryTtb != null) {
    ttbValue = libraryTtb;
    ttbSourceLabel = describeTtbSource(identity.id, null);
  } else if (rawgTtb != null) {
    ttbValue = rawgTtb;
    ttbSourceLabel = "RAWG";
  }

  const ttbAria =
    ttbValue != null ? `${ttbSourceLabel ?? "Time to beat"} ${ttbValue} hours` : "Time to beat data unavailable";

  return {
    identity,
    libraryItems,
    rawg,
    sanitizedDescription,
    backgroundImage,
    coverUrl,
    coverAlt,
    criticBadge,
    criticSources,
    ttb: {
      value: ttbValue,
      sourceLabel: ttbSourceLabel,
      aria: ttbAria,
    },
    genres: rawg?.genres ?? [],
    tags: rawg?.tags ?? [],
    developers: rawg?.developers ?? [],
    publishers: rawg?.publishers ?? [],
    releaseDate: rawg?.released ?? null,
    esrb: rawg?.esrb ?? null,
    stores: rawg?.stores ?? [],
    screenshots: rawg?.screenshots ?? [],
    movies: rawg?.movies ?? [],
    ocScore,
    mcScore,
    rawgScore,
    steamPrice: steamExtras.price,
    steamNews: steamExtras.news,
    steamAchievements: steamExtras.achievements,
    steamOwned: steamExtras.owned,
    steamRecent: steamExtras.recent,
    steamCurrentPlayers: steamExtras.currentPlayers,
    rawgStatus: flags.rawgEnabled ? sources.rawgStatus : "off",
  };
}
