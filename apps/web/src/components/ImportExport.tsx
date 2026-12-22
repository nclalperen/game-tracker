import { useCallback, useEffect, useState } from "react";
import { toCSV } from "@tracker/core";
import { db } from "@/db";
import {
  countStored,
  describeCounts,
  downloadFile,
  fileStamp,
  getLastBackupISO,
  saveBackupFile,
  type Counts,
} from "@/utils/backupFile";
import RestoreBackup, { describeSaved } from "@/components/RestoreBackup";
import { SettingsCard, StatusLine, useTask } from "@/components/settings/ui";

/** Carries the result across the reload that follows a restore. */
const RESTORED_KEY = "gt:restored-summary";

export default function ImportExport() {
  const [restored] = useState(() => sessionStorage.getItem(RESTORED_KEY));
  const [state, setState] = useState<{ counts: Counts; lastBackup: string | null } | null>(null);
  const { status, busy, run } = useTask();

  const refresh = useCallback(async () => {
    const [counts, lastBackup] = await Promise.all([countStored(), getLastBackupISO()]);
    setState({ counts, lastBackup });
  }, []);

  useEffect(() => {
    sessionStorage.removeItem(RESTORED_KEY);
    void refresh();
  }, [refresh]);

  const save = () =>
    run("Saving...", async () => {
      const saved = await saveBackupFile();
      if (!saved) return null;
      await refresh();
      return `${describeSaved(saved.name, saved.verified)} It holds ${describeCounts(saved.counts)}.`;
    });

  const exportCsv = () =>
    run("Preparing the list...", async () => {
      const rows = await libraryRows();
      if (!rows.length) throw new Error("There are no games to export yet.");
      const name = `game-tracker-library-${fileStamp()}.csv`;
      downloadFile(toCSV(rows), "text/csv", name);
      return `Created ${name}. It holds the game list only, so it can't replace a backup.`;
    });

  return (
    <SettingsCard
      title="Backup"
      description={
        state ? (
          <>
            <strong>
              {state.lastBackup
                ? `Last backup: ${new Date(state.lastBackup).toLocaleString()}.`
                : "Never backed up."}
            </strong>{" "}
            {describeCounts(state.counts)} {state.lastBackup ? "are stored" : "exist only"} on this device.
          </>
        ) : null
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn" disabled={busy} onClick={save}>
          Save a backup
        </button>
        <RestoreBackup onRestored={(summary) => sessionStorage.setItem(RESTORED_KEY, summary)} />
        <button type="button" className="btn-ghost" disabled={busy} onClick={exportCsv}>
          Export games as CSV
        </button>
      </div>
      {status ? (
        <StatusLine status={status} />
      ) : restored ? (
        <StatusLine status={{ tone: "ok", text: `Backup restored: ${restored}.` }} />
      ) : null}
    </SettingsCard>
  );
}

/**
 * Library rows with their titles, in a form that the import wizard reads back. Every
 * row gets every column, as `toCSV` reads the headers from the first. The named ones
 * are always there, so the wizard never takes another column for a missing one.
 */
async function libraryRows(): Promise<Record<string, unknown>[]> {
  const [library, identities] = await Promise.all([db.library.toArray(), db.identities.toArray()]);
  const byId = new Map(identities.map((identity) => [identity.id, identity]));
  const rows: Record<string, unknown>[] = library.map(({ priceTRY: _oldName, playtimeForeverMin, ...item }) => {
    const identity = byId.get(item.identityId);
    return {
      title: identity?.title,
      platform: identity?.platform,
      memberId: item.memberId,
      accountId: item.accountId,
      price: item.price,
      currencyCode: item.currencyCode,
      acquiredAt: item.acquiredAt,
      // Tells games of one title apart. The wizard finds the address in any column, so the
      // name must not have "store", "game" or "service" in it, which it takes for other fields.
      steamLink: identity?.appid ? `https://store.steampowered.com/app/${identity.appid}` : undefined,
      // Two decimals are enough to get the exact minutes back.
      hoursPlayed: playtimeForeverMin == null ? undefined : Number((playtimeForeverMin / 60).toFixed(2)),
      ...item,
      // The app shows the hours of the game itself before those of the library row.
      ttbMedianMainH: identity?.ttbMedianMainH ?? item.ttbMedianMainH,
    };
  });
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return rows.map((row) => Object.fromEntries(columns.map((column) => [column, writeNumber(row[column])])));
}

/** "11.383" would be read as thousands, so a third decimal is followed by a zero. */
function writeNumber(value: unknown): unknown {
  return typeof value === "number" ? String(value).replace(/\.\d{3}$/, "$&0") : value;
}
