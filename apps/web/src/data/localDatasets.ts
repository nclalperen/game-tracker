import { normalizeTitleKey } from "@/utils/normalize";
import { pickHours, type HltbIndex, type HltbValue } from "./hltbIndex";

const HLTB_INDEX_URL = "/hookdata/hltb.index.json";

let hltbLoadPromise: Promise<Map<string, HltbValue>> | null = null;

function loadHltbIndex(): Promise<Map<string, HltbValue>> {
  if (!hltbLoadPromise) {
    hltbLoadPromise = (async () => {
      const resp = await fetch(HLTB_INDEX_URL);
      if (!resp.ok) throw new Error(`Failed to load ${HLTB_INDEX_URL} (${resp.status})`);
      const index = (await resp.json()) as HltbIndex;
      // A Map, because a plain object also answers to names like "constructor".
      return new Map(Object.entries(index.titles));
    })().catch((err) => {
      hltbLoadPromise = null; // let the next lookup try again
      throw err;
    });
  }
  return hltbLoadPromise;
}

export async function lookupLocalHLTB(title: string, platform?: string): Promise<number | null> {
  const index = await loadHltbIndex();
  const key = normalizeTitleKey(title);
  const value = key ? index.get(key) : undefined;
  return value === undefined ? null : pickHours(value, platform);
}
