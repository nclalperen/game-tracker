import { invoke } from "@tauri-apps/api/core";
import { criticScoreOf, playTimeOf } from "@tracker/core";
import { call } from "./call";

export const isTauri =
  typeof window !== "undefined" && Boolean((window as any).__TAURI_INTERNALS__);

export type HLTBResult = {
  mainMedianHours: number | null;
  source: "hltb" | "hltb-cache";
};

/**
 * The country Steam is asked for. Steam has no code for the Eurozone and answers "eu" with US prices,
 * so a euro country stands in for it. France rather than Germany, where some games are not sold.
 */
export function steamCountry(region: string): string {
  const code = region.trim().toLowerCase();
  return code === "eu" ? "fr" : code;
}

export type SteamPriceResult = { price: number; currency: string } | null;

/** Throws a `DesktopError` with code "source_refused" once the site has said no; then it is not asked again in this run. */
export async function fetchHLTB(title: string): Promise<HLTBResult> {
  if (!isTauri) throw new Error("Desktop-only: run Tauri to use HLTB.");
  const res = await call<{ main_median_hours?: number | null; source?: string }>("hltb_search", { title });
  return {
    mainMedianHours: playTimeOf(res?.main_median_hours),
    source: res?.source === "hltb-cache" ? "hltb-cache" : "hltb",
  };
}

export async function fetchSteamPrice(appid: number, region: string): Promise<SteamPriceResult> {
  if (!isTauri) throw new Error("Desktop-only: run Tauri to fetch Steam price.");
  const res = await invoke<{ price?: number | null; currency?: string | null }>("get_steam_price_try", {
    appid,
    region: steamCountry(region),
  });
  if (res == null || res.price == null || !res.currency) {
    return null;
  }
  return { price: res.price, currency: res.currency.toUpperCase() };
}

/** The score from 1 to 100, or null if OpenCritic has none. */
export async function fetchOpenCriticScore(title: string): Promise<number | null> {
  if (!isTauri) throw new Error("Desktop-only: run Tauri to fetch OpenCritic scores.");
  const res = await call<number | null>("get_opencritic_score", { title });
  return criticScoreOf(res);
}

/** Shows the Windows save window. Returns the file's name once it is written and checked, or null if the user closes it. */
export async function saveBackupWithDialog(suggestedName: string, contents: string): Promise<string | null> {
  if (!isTauri) throw new Error("Desktop-only: the browser has its own save dialog.");
  return await call<string | null>("save_backup_cmd", { suggestedName, contents });
}

export type DiagnosticsPayload = {
  logs: unknown[];
  digests: unknown[];
  settings: unknown[];
  versions?: Record<string, unknown>;
  console: string[];
};

export async function packDiagnostics(payload: DiagnosticsPayload): Promise<string> {
  if (!isTauri) throw new Error("Desktop-only: diagnostics export requires the Tauri app.");
  return await invoke<string>("pack_diagnostics_cmd", { payload });
}
