import { useState } from "react";
import { Link } from "react-router-dom";
import { db, getSteamPriceRow, notifyWishlistChanged, upsertSteamPriceRow, withoutSteamAmounts } from "@/db";
import { lookupLocalHLTB } from "@/data/localDatasets";
import { fetchOpenCriticScore, isTauri } from "@/desktop/bridge";
import { getPrice, type SteamPrice } from "@/desktop/steamBridge";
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
import { updatedFor, updateEach, updateMessage, type Progress, type Run, type RunWords } from "./updateRun";

function useLocalFlag(key: string) {
  const [enabled, setEnabled] = useState(() => localStorage.getItem(key) === "1");
  const update = (next: boolean) => {
    setEnabled(next);
    localStorage.setItem(key, next ? "1" : "0");
  };
  return [enabled, update] as const;
}

/** The message about a run. One that failed is thrown, because `useTask` shows errors in red. */
function tellRun(run: Run, words: RunWords): string {
  const { text, failed } = updateMessage(run, words);
  if (failed) throw new Error(text);
  return text;
}

async function updatePlayTimes(onProgress: Progress): Promise<string> {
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
  return `Finished. ${updatedFor("play times", updated)}`;
}

/** Every library game with a Steam number, then the wishlist games that are not in the library. Each comes once, with all its copies. */
async function gamesToPrice(): Promise<{ appid: number; libraryIds: string[] }[]> {
  const rows = await db.library.toArray();
  const identities = await db.identities.bulkGet(rows.map((row) => row.identityId));
  const copies = new Map<number, string[]>();
  rows.forEach((row, index) => {
    const appid = identities[index]?.appid;
    if (appid) copies.set(appid, [...(copies.get(appid) ?? []), row.id]);
  });
  for (const { appid } of await db.wishlists.toArray()) {
    if (appid > 0 && !copies.has(appid)) copies.set(appid, []);
  }
  return Array.from(copies, ([appid, libraryIds]) => ({ appid, libraryIds }));
}

/** Removes what is saved about a price that Steam no longer has. Returns whether there was anything. */
async function removeSteamPrice(appid: number): Promise<boolean> {
  const entries = await db.wishlists.where("appid").equals(appid).toArray();
  const had = Boolean(await getSteamPriceRow(appid)) || entries.some((item) => item.final != null || item.initial != null);
  await db.steamPrices.delete(appid);
  await db.wishlists.bulkPut(entries.map(withoutSteamAmounts));
  return had;
}

async function updatePrices(onProgress: Progress): Promise<string> {
  const run = await updateEach(await gamesToPrice(), onProgress, async ({ appid, libraryIds }) => {
    // Read for each game, because the region can be changed while this runs.
    const region = await getSteamRegion();
    let price: SteamPrice | null;
    try {
      // Null means Steam answered that it has no price for this game. No answer is an error.
      price = await getPrice(appid, region, { fresh: true });
    } catch (error) {
      console.error("Price update failed for", appid, error);
      return "unanswered";
    }
    try {
      // The import review shows prices, and an import stops if one has changed since. So they wait for it.
      while (isImportReviewOpen()) await importReviewLeft();
      let changed = true;
      const saved = await saveForRegion(region, async () => {
        if (!price) {
          changed = await removeSteamPrice(appid);
          return;
        }
        const { currency, initial, final, discountPercent, lastFetchedISO } = price;
        const amounts = { currency, initial, final, discountPercent, lastFetchedISO };
        await db.wishlists.where("appid").equals(appid).modify((item) => {
          Object.assign(item, amounts);
          if (item.saleEndISO && Date.parse(item.saleEndISO) <= Date.now()) item.saleEndISO = null;
        });
        // A game that is only on the wishlist keeps its price there. Without a row of its own
        // it leaves Deals when it leaves the wishlist.
        if (libraryIds.length || (await getSteamPriceRow(appid))) await upsertSteamPriceRow({ appid, ...amounts });
        for (const id of libraryIds) await fillMissingPrice(id, final / 100, currency);
      });
      if (!saved) return "regionChanged";
      return changed ? "updated" : "unchanged";
    } catch (error) {
      console.error("Saving the price failed for", appid, error);
      return "unsaved";
    }
  });
  if (run.updated) notifyWishlistChanged();
  return tellRun(run, { what: "prices", source: "Steam", stopped: "Check your internet connection and try again." });
}

/** Every library game with a title and a copy to score. A Metacritic score stays, and each game comes once, however many members own it. */
async function gamesToScore(): Promise<{ id: string; title: string }[]> {
  const copies = (await db.library.toArray()).filter((row) => row.mcScore == null);
  const identities = await db.identities.bulkGet([...new Set(copies.map((row) => row.identityId))]);
  return identities.flatMap((game) => (game?.title && game.mcScore == null ? [{ id: game.id, title: game.title }] : []));
}

/** Saves an OpenCritic score by the rule of the import look-up: a Metacritic score stays. Returns whether it was saved. */
async function saveOpenCriticScore(identityId: string, score: number): Promise<boolean> {
  return db.transaction("rw", db.library, db.identities, async () => {
    const identity = await db.identities.get(identityId);
    if (!identity || identity.mcScore != null) return false;
    const copies = (await db.library.where("identityId").equals(identityId).toArray()).filter((row) => row.mcScore == null);
    if (!copies.length) return false;
    const ocScore = Math.round(score);
    await db.identities.update(identityId, { ocScore, criticScoreSource: "opencritic" });
    for (const { id } of copies) await db.library.update(id, { ocScore });
    return true;
  });
}

async function updateCriticScores(onProgress: Progress): Promise<string> {
  if (!(await getKeyStatuses()).opencritic.set) throw new MissingKeyError("opencritic");
  const run = await updateEach(await gamesToScore(), onProgress, async ({ id, title }) => {
    let score: number | null;
    try {
      score = await fetchOpenCriticScore(title);
    } catch (error) {
      if (isMissingKeyError(error)) throw new MissingKeyError("opencritic");
      if (isOpenCriticRefusal(error)) return "refused";
      console.error("OpenCritic update failed for", id, error);
      return "unanswered";
    }
    if (score == null) return "unchanged";
    try {
      // The import review shows scores too.
      while (isImportReviewOpen()) await importReviewLeft();
      return (await saveOpenCriticScore(id, score)) ? "updated" : "unchanged";
    } catch (error) {
      console.error("Saving the critic score failed for", id, error);
      return "unsaved";
    }
  });
  return tellRun(run, { what: "critic scores", source: "OpenCritic", stopped: "Check your key and connection." });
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

  const start = (what: string, task: (onProgress: Progress) => Promise<string>) =>
    run(`Updating ${what}...`, async () => {
      try {
        return await task((done, total) => setProgress(`Updating ${what}: ${done} of ${total}`));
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
