import { useState } from "react";
import { Link } from "react-router-dom";
import { db, getSteamPriceRow, notifyWishlistChanged, upsertSteamPriceRow, withoutSteamAmounts } from "@/db";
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

/** After this many games in a row without an answer the source is gone, and asking on would only take time. */
const FAILURES_TO_STOP = 5;

const games = (count: number) => `${count} ${count === 1 ? "game" : "games"}`;
const updatedFor = (what: string, count: number) => `Updated ${what} for ${games(count)}.`;
const notUpdated = (count: number) => `${games(count)} ${count === 1 ? "was" : "were"} not updated`;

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

/** Every library game, then the wishlist games that are not in the library. */
async function gamesToPrice(): Promise<{ appid?: number | null; libraryId?: string }[]> {
  const rows = await db.library.toArray();
  const identities = await db.identities.bulkGet(rows.map((row) => row.identityId));
  const owned = rows.map((row, index) => ({ appid: identities[index]?.appid, libraryId: row.id }));
  const ownedAppIds = new Set(owned.map((game) => game.appid));
  const wished = new Set((await db.wishlists.toArray()).map((item) => item.appid));
  return [...owned, ...[...wished].filter((appid) => appid > 0 && !ownedAppIds.has(appid)).map((appid) => ({ appid }))];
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
  const toPrice = await gamesToPrice();
  let updated = 0;
  let failed = 0;
  let failedInARow = 0;
  let notAsked = 0;
  let regionChanged = 0;
  for (const [index, { appid, libraryId }] of toPrice.entries()) {
    if (!appid) continue;
    if (failedInARow === FAILURES_TO_STOP) {
      notAsked++;
      continue;
    }
    onProgress(index + 1, toPrice.length);
    // Read for each game, because the region can be changed while this runs.
    const region = await getSteamRegion();
    try {
      // Null means Steam answered that it has no price for this game. No answer is an error.
      const price = await getPrice(appid, region, { fresh: true });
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
        if (libraryId || (await getSteamPriceRow(appid))) await upsertSteamPriceRow({ appid, ...amounts });
        if (libraryId) await fillMissingPrice(libraryId, final / 100, currency);
      });
      failedInARow = 0;
      if (!saved) regionChanged++;
      else if (changed) updated++;
    } catch (error) {
      console.error("Price update failed for", appid, error);
      failed++;
      failedInARow++;
    }
  }
  if (updated) notifyWishlistChanged();
  const unreachable = "Steam could not be reached. Check your internet connection and try again.";
  if (failed && !updated) throw new Error(unreachable);
  const result = [updatedFor("prices", updated)];
  if (regionChanged) result.push(`${notUpdated(regionChanged)}, because the region was changed meanwhile.`);
  if (notAsked) {
    result.push(`${notUpdated(failed + notAsked)}, because ${unreachable}`);
    throw new Error(`Stopped. ${result.join(" ")}`);
  }
  if (failed) result.push(`${notUpdated(failed)}, because Steam did not answer. Try again later.`);
  return `Finished. ${result.join(" ")}`;
}

/** Saves an OpenCritic score by the rule of the import look-up: a Metacritic score stays. Returns whether it was saved. */
async function saveOpenCriticScore(libraryId: string, score: number): Promise<boolean> {
  return db.transaction("rw", db.library, db.identities, async () => {
    const game = await gameWithoutMetacritic(libraryId);
    if (!game) return false;
    const ocScore = Math.round(score);
    await db.identities.update(game.id, { ocScore, criticScoreSource: "opencritic" });
    await db.library.update(libraryId, { ocScore });
    return true;
  });
}

async function gameWithoutMetacritic(libraryId: string) {
  const row = await db.library.get(libraryId);
  const identity = row && (await db.identities.get(row.identityId));
  return identity && (identity.mcScore ?? row.mcScore) == null ? identity : null;
}

async function updateCriticScores(onProgress: Progress): Promise<string> {
  if (!(await getKeyStatuses()).opencritic.set) throw new MissingKeyError("opencritic");
  const rows = await db.library.toArray();
  let updated = 0;
  let failed = 0;
  let failedInARow = 0;
  let notAsked = 0;
  let refused = false;
  for (const [index, row] of rows.entries()) {
    try {
      const game = await gameWithoutMetacritic(row.id);
      if (!game?.title) continue;
      if (refused || failedInARow === FAILURES_TO_STOP) {
        notAsked++;
        continue;
      }
      onProgress(index + 1, rows.length);
      const score = await fetchOpenCriticScore(game.title);
      failedInARow = 0;
      if (score == null) continue;
      // The import review shows scores too.
      while (isImportReviewOpen()) await importReviewLeft();
      if (await saveOpenCriticScore(row.id, score)) updated++;
    } catch (error) {
      if (isMissingKeyError(error)) throw new MissingKeyError("opencritic");
      failed++;
      if (isOpenCriticRefusal(error)) {
        refused = true;
        continue;
      }
      console.error("OpenCritic update failed for", row.id, error);
      failedInARow++;
    }
  }
  const done = updatedFor("critic scores", updated);
  if (refused) {
    const counts = updated ? ` ${done} ${notUpdated(failed + notAsked)}.` : "";
    throw new Error(`OpenCritic refused your key, so the update stopped.${counts} Check the key in Keys and data.`);
  }
  const unreachable = "OpenCritic could not be reached. Check your key and connection.";
  if (failed && !updated) throw new Error(unreachable);
  if (notAsked) throw new Error(`Stopped. ${done} ${notUpdated(failed + notAsked)}, because ${unreachable}`);
  if (failed) return `Finished. ${done} ${notUpdated(failed)}, because OpenCritic did not answer. Try again later.`;
  return `Finished. ${done}`;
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
