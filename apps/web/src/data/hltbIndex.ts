/**
 * Compact form of the time-to-beat dataset: only what a lookup needs.
 * `scripts/build-hltb-index.ts` writes it and `localDatasets.ts` reads it.
 * No app imports here, so the script can share this file.
 */

/** Hours for the main story. A list when the answer depends on the platform. */
export type HltbValue = number | Array<[hours: number, platforms: string]>;

export type HltbIndex = {
  version: 1;
  titles: Record<string, HltbValue>;
};

export type HltbSourceEntry = {
  hours: number;
  /** How many players reported a time; the best-supported entry wins. */
  count: number;
  platforms: string[];
};

/** Sorted by support, so a reader can take the first entry that fits. */
export function compactEntries(entries: HltbSourceEntry[]): HltbValue {
  const ranked = [...entries].sort((a, b) => b.count - a.count);
  const [best] = ranked;
  if (ranked.every((entry) => entry.hours === best.hours)) return best.hours;
  return ranked.map((entry) => [entry.hours, entry.platforms.join(",")]);
}

export function pickHours(value: HltbValue, platform?: string): number {
  if (typeof value === "number") return value;
  const target = platform?.toLowerCase();
  const match = target
    ? value.find(([, platforms]) => platforms.split(",").some((name) => name.includes(target)))
    : undefined;
  return (match ?? value[0])[0];
}
