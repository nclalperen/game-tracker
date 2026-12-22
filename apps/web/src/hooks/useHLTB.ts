import { cleanSearchTitle } from "@tracker/core";
import { isTauri, fetchHLTB } from "@/desktop/bridge";
import { lookupLocalHLTB } from "@/data/localDatasets";
import { useVendorFlag, isVendorEnabled } from "@/state/vendorFlags";

export function useHLTB() {
  const enabled = useVendorFlag("hltb");

  /** Null hours mean that HowLongToBeat has none; a 0 in its data means the same. Throws when it refused or could not be reached. */
  async function fetchTTB(title: string, platform?: string): Promise<{
    mainMedianHours: number | null;
    source: "hltb-local" | "hltb" | "hltb-cache" | "off";
  }> {
    if (!isVendorEnabled("hltb")) {
      return { mainMedianHours: null, source: "off" };
    }

    let localError: unknown;
    try {
      const localHours = await lookupLocalHLTB(title, platform);
      if (localHours) {
        return { mainMedianHours: localHours, source: "hltb-local" };
      }
    } catch (err) {
      console.warn("HLTB local lookup failed", err);
      localError = err;
    }

    if (isTauri) {
      const res = await fetchHLTB(cleanSearchTitle(title));
      return { mainMedianHours: res.mainMedianHours || null, source: res.source };
    }

    // In the browser the list was the only source.
    if (localError) throw localError;
    return { mainMedianHours: null, source: "off" };
  }

  return { enabled, fetchTTB };
}
