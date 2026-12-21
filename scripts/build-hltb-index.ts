import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "csv-parse";
import { compactEntries, type HltbIndex, type HltbSourceEntry } from "../apps/web/src/data/hltbIndex";
import { normalizeTitle } from "../packages/core/src/data/normalizeTitle";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INPUT = path.resolve(process.argv[2] ?? path.join(ROOT, "scripts/data/hltb_data.csv"));
const OUTPUT = path.join(ROOT, "apps/web/public/hookdata/hltb.index.json");

async function main() {
  const byTitle = new Map<string, HltbSourceEntry[]>();
  let rows = 0;

  const parser = createReadStream(INPUT).pipe(parse({ columns: true, bom: true, skip_empty_lines: true }));
  for await (const row of parser as AsyncIterable<Record<string, string>>) {
    rows += 1;
    const key = normalizeTitle(row.game_game_name?.trim());
    const seconds = Number(row.game_comp_main);
    if (!key || !Number.isFinite(seconds) || seconds <= 0) continue;

    const entry: HltbSourceEntry = {
      hours: Math.round((seconds / 3600) * 10) / 10,
      count: Number(row.game_comp_main_count) || 0,
      platforms: (row.platform_platform || row.game_profile_platform || "")
        .split(/[,/]/)
        .map((name) => name.trim().toLowerCase())
        .filter(Boolean),
    };
    const entries = byTitle.get(key);
    if (entries) entries.push(entry);
    else byTitle.set(key, [entry]);
  }
  if (byTitle.size === 0) throw new Error(`No usable rows in ${INPUT}`);

  // Sorted, so a rebuild from the same data gives the same file.
  const keys = [...byTitle.keys()].sort();
  const index: HltbIndex = {
    version: 1,
    titles: Object.fromEntries(keys.map((key) => [key, compactEntries(byTitle.get(key)!)])),
  };
  const json = JSON.stringify(index);
  await fs.writeFile(OUTPUT, json, "utf8");
  console.log(`HLTB index: ${keys.length} titles from ${rows} rows -> ${path.relative(ROOT, OUTPUT)} (${Buffer.byteLength(json)} bytes)`);
}

main().catch((err) => {
  console.error("[build-hltb-index] failed:", err);
  process.exit(1);
});
