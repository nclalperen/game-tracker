import { db, getSetting, setSetting } from "@/db";
import { isTauri, saveBackupWithDialog } from "@/desktop/bridge";
import { createBackup } from "@/utils/backup";
import { UserError } from "@/utils/userError";

const LAST_BACKUP_KEY = "backup.lastAtISO";

export type Counts = { games: number; wishlist: number; plans: number; sessions: number };

export type SavedBackup = {
  name: string;
  /** True when the app read the saved file back and it matched. */
  verified: boolean;
  counts: Counts;
};

type SaveFilePicker = (options: {
  suggestedName: string;
  types: Array<{ description: string; accept: Record<string, string[]> }>;
}) => Promise<FileSystemFileHandle>;

export function countTables(tables: Record<string, object[]>): Counts {
  return {
    games: tables.library?.length ?? 0,
    wishlist: tables.wishlists?.length ?? 0,
    plans: tables.plans?.length ?? 0,
    sessions: tables.sessions?.length ?? 0,
  };
}

export async function countStored(): Promise<Counts> {
  const [games, wishlist, plans, sessions] = await Promise.all([
    db.library.count(),
    db.wishlists.count(),
    db.plans.count(),
    db.sessions.count(),
  ]);
  return { games, wishlist, plans, sessions };
}

/** For example "214 games, 31 wishlist items and 96 play sessions". */
export function describeCounts(counts: Counts): string {
  const part = (count: number, one: string, many: string) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
  const parts = [part(counts.games, "game", "games")];
  if (counts.wishlist) parts.push(part(counts.wishlist, "wishlist item", "wishlist items"));
  if (counts.plans) parts.push(part(counts.plans, "plan", "plans"));
  if (counts.sessions) parts.push(part(counts.sessions, "play session", "play sessions"));
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
}

/** Local date and time, so two files from one day don't share a name. */
export function fileStamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}`
  );
}

export function downloadFile(content: string, type: string, name: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // Revoking straight away can cancel a large download that has not started.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Save a backup file. The Windows app and browsers with a save dialog read the file
 * back and compare it; otherwise it is a normal download, which a page can't check.
 * Returns null if the user closes the save dialog.
 */
export async function saveBackupFile(): Promise<SavedBackup | null> {
  const suggestedName = `game-tracker-backup-${fileStamp()}.json`;
  if (isTauri) {
    const backup = await createBackup();
    const name = await saveBackupWithDialog(suggestedName, JSON.stringify(backup));
    if (name === null) return null;
    await setSetting(LAST_BACKUP_KEY, backup.createdAtISO);
    return { name, verified: true, counts: countTables(backup.tables) };
  }

  const picker = (window as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker;
  let handle: FileSystemFileHandle | null = null;
  if (picker) {
    try {
      // Must come first: browsers only allow it straight after a click.
      handle = await picker({
        suggestedName,
        types: [{ description: "Game Tracker backup", accept: { "application/json": [".json"] } }],
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return null;
      console.warn("Save dialog unavailable, downloading instead", error);
    }
  }

  const backup = await createBackup();
  const content = JSON.stringify(backup);
  if (handle) {
    let saved: string;
    try {
      const writer = await handle.createWritable();
      await writer.write(content);
      await writer.close();
      saved = await (await handle.getFile()).text();
    } catch (error) {
      throw new UserError(describeWriteError(error), error);
    }
    if (saved !== content) {
      throw new Error("The backup did not save correctly. Try again, or pick another folder.");
    }
  } else {
    downloadFile(content, "application/json", suggestedName);
  }
  await setSetting(LAST_BACKUP_KEY, backup.createdAtISO);
  return { name: handle?.name ?? suggestedName, verified: handle !== null, counts: countTables(backup.tables) };
}

function describeWriteError(error: unknown): string {
  switch (error instanceof DOMException ? error.name : null) {
    case "NotAllowedError":
    case "NoModificationAllowedError":
      return "The backup was not saved, because writing there isn't allowed. Pick another folder.";
    case "QuotaExceededError":
      return "The backup was not saved, because the disk is full. Free some space, or pick another disk.";
    default:
      return "The backup could not be saved there. Try again, or pick another folder.";
  }
}

export async function getLastBackupISO(): Promise<string | null> {
  return (await getSetting<string>(LAST_BACKUP_KEY)) ?? null;
}
