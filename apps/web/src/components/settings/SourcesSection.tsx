import { useState } from "react";
import { Link } from "react-router-dom";
import { db, getSteamPriceRow, notifyWishlistChanged, upsertSteamPriceRow } from "@/db";
import { lookupLocalHLTB } from "@/data/localDatasets";
import { fetchOpenCriticScore, isTauri } from "@/desktop/bridge";
import { getPrice } from "@/desktop/steamBridge";
import { getKeyStatuses, isMissingKeyError, MissingKeyError, useKeyStatuses } from "@/state/apiKeys";
import {
  fillMissingPrice,
  isOpenCriticRefusal,
  useEnrichmentRunner,
} from "@/state/enrichmentRunner";
import { importReviewLeft, isImportReviewOpen } from "@/state/importReview";
import { getSteamRegion, saveForRegion } from "@/state/steamRegion";
import { setVendorFlag, useVendorFlag, type VendorKey } from "@/state/vendorFlags";
import { getOwnPlayTime } from "@/utils/playTime";
import { CheckRow, SettingsCard, StatusLine, useTask } from "./ui";

function useLocalFlag(key: string) {
  const [enabled, setEnabled] = useState(() => localStorage.getItem(key) === "1");
  const update = (next: boolean) => {
    setEnabled(next);
    localStorage.setItem(key, next ? "1" : "0");
  };
  return [enabled, update] as const;
}

type Progress = (done: number, total: number) => void;

async function updatePlayTimes(onProgress: Progress): Promise<number> {
  const rows = await db.library.toArray();
  let updated = 0;
  for (const [index, row] of rows.entries()) {
    onProgress(index + 1, rows.length);
    try {
      const identity = await db.identities.get(row.identityId);
      if (!identity?.title || (await getOwnPlayTime(identity)) != null) continue;
      const hours = await lookupLocalHLTB(identity.title, identity.platform ?? undefined);
      if (hours == null) continue;
      await db.library.update(row.id, { ttbMedianMainH: hours });
      await db.identities.update(row.identityId, { ttbSource: "hltb-local", ttbMedianMainH: hours });
      updated++;
    } catch (error) {
      console.error("Play time update failed for", row.identityId, error);
    }
  }
  return updated;
}

/** Every library game, then the wishlist games that are not in the library. */
async function gamesToPrice(): Promise<{ appid?: number | null; libraryId?: string }[]> {
  const rows = await db.library.toArray();
  const identities = await db.identities.bulkGet(rows.map((row) => row.identityId));
  const games = rows.map((row, index) => ({ appid: identities[index]?.appid, libraryId: row.id }));
  const owned = new Set(games.map((game) => game.appid));
  const wished = new Set((await db.wishlists.toArray()).map((item) => item.appid));
  return [...games, ...[...wished].filter((appid) => appid > 0 && !owned.has(appid)).map((appid) => ({ appid }))];
}

async function updatePrices(onProgress: Progress): Promise<number> {
  const games = await gamesToPrice();
  let updated = 0;
  let lastError: unknown = null;
  for (const [index, { appid, libraryId }] of games.entries()) {
    onProgress(index + 1, games.length);
    if (!appid) continue;
    // Read for each game, because the region can be changed while this runs.
    const region = await getSteamRegion();
    try {
      const price = await getPrice(appid, region, { fresh: true });
      if (!price) continue;
      const { currency, initial, final, discountPercent, lastFetchedISO } = price;
      // The import review shows prices, and an import stops if one has changed since. So they wait for it.
      while (isImportReviewOpen()) await importReviewLeft();
      const saved = await saveForRegion(region, async () => {
        const amounts = { currency, initial, final, discountPercent, lastFetchedISO };
        await db.wishlists.where("appid").equals(appid).modify(amounts);
        // A saved Steam price is shown before the wishlist's own. Adding one for a game that is only
        // on the wishlist would hide the prices of later wishlist syncs, and keep the game in Deals.
        if (libraryId || (await getSteamPriceRow(appid))) await upsertSteamPriceRow({ appid, ...amounts });
        if (libraryId) await fillMissingPrice(libraryId, final / 100, currency);
      });
      if (saved) updated++;
    } catch (error) {
      console.error("Price update failed for", appid, error);
      lastError = error;
    }
  }
  if (updated) notifyWishlistChanged();
  if (lastError && !updated) throw new Error("Steam could not be reached. Check your internet connection and try again.");
  return updated;
}

async function updateCriticScores(onProgress: Progress): Promise<number> {
  if (!(await getKeyStatuses()).opencritic.set) throw new MissingKeyError("opencritic");
  const rows = await db.library.toArray();
  let updated = 0;
  let lastError: unknown = null;
  let refused = false;
  for (const [index, row] of rows.entries()) {
    onProgress(index + 1, rows.length);
    try {
      const identity = await db.identities.get(row.identityId);
      if (!identity?.title) continue;
      const score = await fetchOpenCriticScore(identity.title);
      if (score == null) continue;
      await db.library.update(row.id, { ocScore: score });
      updated++;
    } catch (error) {
      if (isMissingKeyError(error)) throw new MissingKeyError("opencritic");
      if (isOpenCriticRefusal(error)) {
        refused = true;
        break;
      }
      console.error("OpenCritic update failed for", row.id, error);
      lastError = error;
    }
  }
  if (refused) throw new Error("OpenCritic refused your key, so the update stopped. Check the key in Keys and data.");
  if (lastError && !updated) throw new Error("OpenCritic could not be reached. Check your key and connection.");
  return updated;
}

function SourcesCard({ openCritic, setOpenCritic }: { openCritic: boolean; setOpenCritic: (on: boolean) => void }) {
  const { statuses } = useKeyStatuses();
  const [changing, setChanging] = useState<VendorKey | null>(null);
  const flags: Record<VendorKey, boolean> = {
    rawg: useVendorFlag("rawg"),
    hltb: useVendorFlag("hltb"),
    metacritic: useVendorFlag("metacritic"),
  };

  const toggle = async (key: VendorKey, value: boolean) => {
    setChanging(key);
    try {
      await setVendorFlag(key, value);
    } finally {
      setChanging(null);
    }
  };

  const keyNote = (name: "rawg" | "opencritic") =>
    statuses && !statuses[name].set ? (
      <>
        {" "}
        Needs a key. <Link className="underline" to="#keys">Add it in Keys and data</Link>.
      </>
    ) : null;

  return (
    <SettingsCard title="Where game info comes from" description="Turn off any source you don't want the app to contact.">
      <CheckRow
        label="RAWG"
        description={<>Covers, screenshots, and scores when others have none.{keyNote("rawg")}</>}
        checked={flags.rawg}
        disabled={changing === "rawg"}
        onChange={(on) => toggle("rawg", on)}
      />
      <CheckRow
        label="HowLongToBeat"
        description="How long games take to finish, from a list built into the app. The desktop app also tries the website, which may refuse."
        checked={flags.hltb}
        disabled={changing === "hltb"}
        onChange={(on) => toggle("hltb", on)}
      />
      <CheckRow
        label="Metacritic"
        description="Critic scores from a list built into the app."
        checked={flags.metacritic}
        disabled={changing === "metacritic"}
        onChange={(on) => toggle("metacritic", on)}
      />
      <CheckRow
        label="OpenCritic"
        description={isTauri ? <>Live critic scores.{keyNote("opencritic")}</> : "Live critic scores. Desktop app only."}
        checked={openCritic}
        disabled={!isTauri}
        onChange={setOpenCritic}
      />
    </SettingsCard>
  );
}

function UpdateAllCard({ openCritic }: { openCritic: boolean }) {
  const hltb = useVendorFlag("hltb");
  const [progress, setProgress] = useState<string | null>(null);
  const { status, busy, run } = useTask();

  const start = (what: string, task: (onProgress: Progress) => Promise<number>) =>
    run(`Updating ${what}...`, async () => {
      try {
        const updated = await task((done, total) => setProgress(`Updating ${what}: ${done} of ${total}`));
        return `Finished. Updated ${what} for ${updated} ${updated === 1 ? "game" : "games"}.`;
      } finally {
        setProgress(null);
      }
    });

  return (
    <SettingsCard title="Update every game" description="Looks up each game in your library again. Steam prices are also updated for your wishlist. Many games take a while.">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-ghost disabled:opacity-50"
          disabled={busy || !hltb}
          onClick={() => start("play times", updatePlayTimes)}
        >
          Update play times
        </button>
        <button
          type="button"
          className="btn-ghost disabled:opacity-50"
          disabled={busy || !isTauri}
          onClick={() => start("prices", updatePrices)}
        >
          Update Steam prices
        </button>
        <button
          type="button"
          className="btn-ghost disabled:opacity-50"
          disabled={busy || !isTauri || !openCritic}
          onClick={() => start("critic scores", updateCriticScores)}
        >
          Update critic scores
        </button>
      </div>
      {!hltb ? (
        <p className="text-sm text-zinc-600">
          To update play times, switch on HowLongToBeat above, under Where game info comes from.
        </p>
      ) : null}
      <p className="text-sm text-zinc-600">Prices you entered stay as they are. Only games without one get the Steam price.</p>
      {!isTauri ? <p className="text-sm text-zinc-600">Prices and critic scores need the desktop app.</p> : null}
      <StatusLine status={busy && progress ? { tone: "busy", text: progress } : status} />
    </SettingsCard>
  );
}

function ImportLookupCard() {
  const { snapshot, resume, halt } = useEnrichmentRunner();
  if (!snapshot.sessionId) return null;
  const state = snapshot.halted ? "Stopped" : snapshot.paused ? "Paused" : "Running";

  return (
    <SettingsCard
      title="Looking up imported games"
      description={`${state}: ${snapshot.completedCount} of ${snapshot.totalRows} done.`}
    >
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn disabled:opacity-50"
          disabled={!snapshot.paused}
          onClick={() => {
            resume();
            window.dispatchEvent(new CustomEvent("gt:show-enrichment"));
          }}
        >
          Resume
        </button>
        <button
          type="button"
          className="btn-ghost disabled:opacity-50"
          disabled={snapshot.halted}
          onClick={() => {
            halt();
            window.dispatchEvent(new CustomEvent("gt:hide-enrichment"));
          }}
        >
          Stop for now
        </button>
      </div>
      {snapshot.message ? <p className="text-sm text-zinc-600">{snapshot.message}</p> : null}
    </SettingsCard>
  );
}

export default function SourcesSection() {
  const [openCritic, setOpenCritic] = useLocalFlag("oc_enabled");
  return (
    <>
      <SourcesCard openCritic={openCritic} setOpenCritic={setOpenCritic} />
      <ImportLookupCard />
      <UpdateAllCard openCritic={openCritic} />
    </>
  );
}
