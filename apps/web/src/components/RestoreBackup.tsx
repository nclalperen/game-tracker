import { useRef, useState } from "react";
import { getEnrichmentRunner } from "@/state/enrichmentRunner";
import { parseBackup, restoreBackup, type ParsedBackup } from "@/utils/backup";
import { countStored, countTables, describeCounts, saveBackupFile, type Counts } from "@/utils/backupFile";
import { Dialog, StatusLine, useTask } from "@/components/settings/ui";
import { UserError } from "@/utils/userError";

type Pending = { fileName: string; backup: ParsedBackup; current: Counts };

/** A button that picks a backup file, shows what is in it, then restores it. */
export default function RestoreBackup({
  className = "btn-ghost",
  onRestored,
}: {
  className?: string;
  /** Called with a summary just before the app reloads. */
  onRestored?: (summary: string) => void;
}) {
  const [pending, setPending] = useState<Pending | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const choosing = useTask();
  const restoring = useTask();
  const saving = useTask();

  const chooseFile = (file: File) =>
    choosing.run("Reading the file...", async () => {
      const backup = parseBackup(await file.text());
      setPending({ fileName: file.name, backup, current: await countStored() });
      return null;
    });

  const confirm = ({ backup }: Pending) =>
    restoring.run("Restoring...", async () => {
      // A running enrichment would keep writing to the rows being replaced.
      getEnrichmentRunner().cancel();
      try {
        await restoreBackup(backup);
      } catch (error) {
        console.error("Restore failed", error);
        throw new UserError("The backup could not be restored, so your current data was left as it was.", error);
      }
      onRestored?.(describeCounts(countTables(backup.tables)));
      // Settings, theme and enrichment state are read when the app starts.
      window.location.reload();
      return "Restored.";
    });

  const hasCurrent = pending !== null && Object.values(pending.current).some((count) => count > 0);

  return (
    <>
      <button type="button" className={className} disabled={choosing.busy} onClick={() => fileInput.current?.click()}>
        Restore a backup
      </button>
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        aria-label="Backup file"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void chooseFile(file);
        }}
      />
      <StatusLine status={choosing.status} />

      {pending ? (
        <Dialog title="Restore this backup?" onClose={restoring.busy ? undefined : () => setPending(null)}>
          <div>
            <p className="break-all font-semibold">{pending.fileName}</p>
            <p className="text-sm text-zinc-600">
              {pending.backup.createdAtISO
                ? `Saved ${new Date(pending.backup.createdAtISO).toLocaleString()}. `
                : "From an older version of the app. "}
              It has {describeCounts(countTables(pending.backup.tables))}
              {pending.backup.preferences ? ", and your settings" : ""}.
            </p>
          </div>
          {hasCurrent ? (
            <div className="space-y-2 rounded-lg border border-amber-600 p-4">
              <p className="font-semibold">
                {pending.backup.partial
                  ? "It replaces the games, accounts and members here now"
                  : "It replaces everything here now"}
              </p>
              <p className="text-sm">
                You have {describeCounts(pending.current)}.
                {pending.backup.partial ? " Play sessions, wishlists, plans and settings stay as they are." : ""} To keep
                what is here now, save a backup of it first.
              </p>
              <button
                type="button"
                className="btn-ghost"
                disabled={saving.busy || restoring.busy}
                onClick={() =>
                  saving.run("Saving...", async () => {
                    const saved = await saveBackupFile();
                    return saved && describeSaved(saved.name, saved.verified);
                  })
                }
              >
                Save a backup first
              </button>
              <StatusLine status={saving.status} />
            </div>
          ) : null}
          <p className="text-sm text-zinc-600">Keys are never in a backup. Keys saved on this device stay as they are.</p>
          <StatusLine status={restoring.status} />
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn-ghost" disabled={restoring.busy} onClick={() => setPending(null)}>
              Cancel
            </button>
            <button type="button" className="btn" disabled={restoring.busy} onClick={() => confirm(pending)}>
              {hasCurrent ? "Replace and restore" : "Restore"}
            </button>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}

export function describeSaved(name: string, verified: boolean): string {
  return verified ? `Saved and checked: ${name}.` : `Created ${name}. Check that it is in your downloads folder.`;
}
