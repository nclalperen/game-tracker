import type { Identity, LibraryItem } from "@tracker/core";
import type { RawgGameCache, RawgMovie, RawgScreenshot, RawgStoreInfo, SteamNewsItem } from "@/db";

export type RawgStatus = "loading" | "ready" | "not-found" | "needs-key" | "key-refused" | "off" | "failed";

export type SteamPriceSummary = {
  amount: number;
  currency: string;
  discountPercent: number | null;
  lastFetchedISO: string;
  source: "steam";
};

export type SteamPlaytimeSummary = {
  playtimeForeverMin: number | null;
  playtimeTwoWeeksMin: number | null;
  lastPlayedAtISO: string | null;
};

export type SteamAchievementViewItem = {
  apiName: string;
  achieved: boolean;
  unlockTime?: number | null;
  displayName: string;
  description?: string | null;
  icon?: string | null;
  iconGray?: string | null;
};

export type SteamAchievementsView = {
  unlocked: number;
  total: number;
  items: SteamAchievementViewItem[];
};

export type GameDetailsData = {
  identity: Identity;
  libraryItems: LibraryItem[];
  rawg: RawgGameCache | null;
  sanitizedDescription: string;
  backgroundImage: string | null;
  coverUrl: string | null;
  coverAlt: string;
  criticBadge?: {
    value: number;
    source: "metacritic" | "opencritic" | "rawg";
    label: string;
    aria: string;
  };
  criticSources: Array<{ source: string; value: number | null }>;
  ttb: {
    value: number | null;
    sourceLabel: string | null;
    aria: string;
  };
  genres: string[];
  tags: string[];
  developers: string[];
  publishers: string[];
  releaseDate: string | null;
  esrb: string | null;
  stores: RawgStoreInfo[];
  screenshots: RawgScreenshot[];
  movies: RawgMovie[];
  ocScore: number | null;
  mcScore: number | null;
  rawgScore: number | null;
  steamPrice: SteamPriceSummary | null;
  steamNews: SteamNewsItem[];
  steamAchievements: SteamAchievementsView | null;
  steamOwned: SteamPlaytimeSummary | null;
  steamRecent: SteamPlaytimeSummary | null;
  steamCurrentPlayers: number | null;
  /** How the optional RAWG lookup went. Local data never waits for it. */
  rawgStatus: RawgStatus;
};

export type SteamExtras = {
  price: SteamPriceSummary | null;
  news: SteamNewsItem[];
  achievements: SteamAchievementsView | null;
  owned: SteamPlaytimeSummary | null;
  recent: SteamPlaytimeSummary | null;
  currentPlayers: number | null;
};
