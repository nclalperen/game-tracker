import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { clearAllData, clearDownloads } from "@/db";
import { clearRawgApiCache } from "@/apis/rawg";
import { resetMCIndexCache } from "@/data/metacriticIndex";
import { isTauri } from "@/desktop/bridge";
import { removeSavedKeys } from "@/state/apiKeys";
import { getEnrichmentRunner } from "@/state/enrichmentRunner";
import { createBackup, restoreBackup, type BackupFile } from "@/utils/backup";
import { countStored, describeCounts, saveBackupFile, type Counts, type SavedBackup } from "@/utils/backupFile";
import { Dialog, SettingRow, SettingsCard, StatusLine, useTask } from "./ui";
import { UserError } from "@/utils/userError";

const CONFIRM_WORD = "DELETE";

export default function StartOverCard() {
  const downloads = useTask();
  const [current, setCurrent] = useState<Counts | null>(null);

  const clearDownloaded = () =>
    downloads.run("Clearing...", async () => {
      await clearDownloads();
      clearRawgApiCache();
      resetMCIndexCache();
      if (isTauri) await invoke("hltb_clear_cache");
      return "Downloaded game info was cleared. Your library is unchanged.";
    });

  return (
    <SettingsCard title="Free up space or start over">
      <SettingRow
        title="Downloaded game info"
        description="Covers, screenshots, news and store prices. Safe to clear, because the app can fetch it again."
      >
        <button type="button" className="btn-ghost" disabled={downloads.busy} onClick={clearDownloaded}>
          Clear downloads
        </button>
      </SettingRow>
      <StatusLine status={downloads.status} />
      <div className="border-t border-zinc-200 pt-4">
        <SettingRow title="Everything" description="Your library, wishlist, plans, history, settings and keys.">
          <button
            type="button"
            className="rounded-lg border border-rose-700 px-3 py-2 text-rose-700 hover:bg-rose-50 [[data-theme=dark]_&]:border-rose-400 [[data-theme=dark]_&]:text-rose-400 [[data-theme=dark]_&]:hover:bg-rose-950"
            onClick={() => void countStored().then(setCurrent)}
          >
            Delete everything
          </button>
        </SettingRow>
      </div>
      {current ? <DeleteEverythingDialog current={current} onClose={() => setCurrent(null)} /> : null}
    </SettingsCard>
  );
}

function DeleteEverythingDialog({ current, onClose }: { current: Counts; onClose: () => void }) {
  const [saved, setSaved] = useState<SavedBackup | null>(null);
  const [typed, setTyped] = useState("");
  /** Kept in memory only, so that the data is really gone once the user leaves. */
  const [deleted, setDeleted] = useState<BackupFile | null>(null);
  const saving = useTask();
  const deleting = useTask();
  const confirmed = saved !== null || typed.trim().toUpperCase() === CONFIRM_WORD;

  const saveFirst = () =>
    saving.run("Saving...", async () => {
      setSaved(await saveBackupFile());
      return null;
    });

  const deleteAll = () =>
    deleting.run("Deleting...", async () => {
      const snapshot = await createBackup();
      // A running enrichment would write its progress back afterwards.
      getEnrichmentRunner().cancel();
      try {
        await removeSavedKeys();
      } catch (error) {
        console.error("Could not remove saved keys", error);
        throw new UserError("Your saved keys could not be removed, so your library was not deleted. Try again.", error);
      }
      await clearAllData();
      setDeleted(snapshot);
      return null;
    });

  const undo = (snapshot: BackupFile) =>
    deleting.run("Bringing it back...", async () => {
      await restoreBackup({ ...snapshot, partial: false });
      window.location.reload();
      return "Your library is back.";
    });

  if (deleted) {
    return (
      <Dialog title="Everything was deleted">
        <p className="text-sm">
          Changed your mind? Undo brings back your library and settings. Your keys were removed too, and you would need to
          add them again.
        </p>
        <p className="text-sm text-zinc-600">Once you go on, or close the app, this can no longer be undone.</p>
        <StatusLine status={deleting.status} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-ghost" disabled={deleting.busy} onClick={() => undo(deleted)}>
            Undo
          </button>
          <button
            type="button"
            className="btn"
            disabled={deleting.busy}
            onClick={() => window.location.assign("/")}
          >
            Start fresh
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title="Delete everything on this device?" onClose={deleting.busy ? undefined : onClose}>
      <p className="text-sm">
        This removes {describeCounts(current)}, your settings, your saved keys and all downloaded game info.
      </p>
      {saved ? (
        <div className="space-y-1 rounded-lg border border-emerald-700 p-4">
          <p className="font-semibold">{saved.verified ? "Backup saved and checked" : "Backup file created"}</p>
          <p className="text-sm">
            {saved.name} holds {describeCounts(saved.counts)}. Keys are not in it.
            {saved.verified ? "" : " Before you go on, check that it is in your downloads folder."}
          </p>
        </div>
      ) : (
        <div className="space-y-3 rounded-lg border border-amber-600 p-4">
          <p className="text-sm">Save a backup first, so you can come back to this library later.</p>
          <button type="button" className="btn" disabled={saving.busy || deleting.busy} onClick={saveFirst}>
            Save a backup
          </button>
          <label className="flex max-w-xs flex-col gap-1 text-sm">
            <span>Or type {CONFIRM_WORD} to go on without one</span>
            <input
              className="input"
              autoComplete="off"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          <StatusLine status={saving.status} />
        </div>
      )}
      <StatusLine status={deleting.status} />
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn-ghost" disabled={deleting.busy} onClick={onClose}>
          Keep my library
        </button>
        <button
          type="button"
          className="rounded-lg bg-rose-700 px-3 py-2 font-medium text-white hover:bg-rose-800 disabled:opacity-50"
          disabled={!confirmed || deleting.busy}
          onClick={deleteAll}
        >
          Delete everything
        </button>
      </div>
    </Dialog>
  );
}
