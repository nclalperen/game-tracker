import { db, DEVICE_ONLY_TABLES } from "@/db";
import { readPreferences, replacePreferences } from "@/utils/preferences";

const BACKUP_FORMAT = "game-tracker-backup";
const BACKUP_FORMAT_VERSION = 1;

/** The four tables held by files from the app's first JSON export. */
const LEGACY_TABLES = ["identities", "library", "accounts", "members"];

/** Every table except those that must stay on the device, such as API keys. */
function backupTables() {
  return db.tables.filter((table) => !DEVICE_ONLY_TABLES.includes(table.name));
}

type Tables = Record<string, object[]>;

export type BackupFile = {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  /** Dexie version of the database the rows were read from. */
  schemaVersion: number;
  createdAtISO: string;
  tables: Tables;
  preferences: Record<string, string>;
};

export type ParsedBackup = {
  createdAtISO: string | null;
  tables: Tables;
  /** Null when the file has none, in which case current preferences are kept. */
  preferences: Record<string, unknown> | null;
  /** True for old files that only hold some tables; the others are left alone. */
  partial: boolean;
};

/** Read the tables in one transaction, so the file is a consistent snapshot. */
export async function createBackup(): Promise<BackupFile> {
  const tables: Tables = {};
  const sources = backupTables();
  await db.transaction("r", sources, async () => {
    for (const table of sources) {
      tables[table.name] = await table.toArray();
    }
  });
  return {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    schemaVersion: db.verno,
    createdAtISO: new Date().toISOString(),
    tables,
    preferences: readPreferences(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLegacyExport(value: Record<string, unknown>): boolean {
  return Array.isArray(value.library) && Array.isArray(value.identities);
}

export function isBackupContent(value: unknown): boolean {
  return isRecord(value) && (value.format === BACKUP_FORMAT || isLegacyExport(value));
}

function readTables(source: Record<string, unknown>, names: string[]): Tables {
  const tables: Tables = {};
  for (const name of names) {
    const rows = source[name];
    if (rows === undefined) continue;
    if (!Array.isArray(rows) || !rows.every(isRecord)) {
      throw new Error(`This backup is damaged: its "${name}" section can't be read.`);
    }
    tables[name] = rows;
  }
  return tables;
}

/** Check a file and return its contents. Throws a message meant for the user. */
export function parseBackup(text: string): ParsedBackup {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This file can't be read. It may be incomplete, or not a Game Tracker backup.");
  }
  if (!isRecord(data) || !isBackupContent(data)) {
    throw new Error("This isn't a Game Tracker backup. To add games from a list, use Import on the Library page.");
  }

  if (data.format !== BACKUP_FORMAT) {
    return {
      createdAtISO: null,
      tables: readTables(data, LEGACY_TABLES),
      preferences: null,
      partial: true,
    };
  }

  if (
    typeof data.formatVersion !== "number" ||
    typeof data.schemaVersion !== "number" ||
    !isRecord(data.tables)
  ) {
    throw new Error("This backup is damaged: some of its details are missing.");
  }
  if (data.formatVersion > BACKUP_FORMAT_VERSION || data.schemaVersion > db.verno) {
    throw new Error("This backup was made by a newer version of Game Tracker. Update the app, then restore it.");
  }
  const known = new Set(backupTables().map((table) => table.name));
  const unknown = Object.keys(data.tables).filter((name) => !known.has(name));
  if (unknown.length) {
    throw new Error(`This backup holds data this version can't store (${unknown.join(", ")}). Nothing was changed.`);
  }
  return {
    createdAtISO: typeof data.createdAtISO === "string" ? data.createdAtISO : null,
    tables: readTables(data.tables, [...known]),
    preferences: isRecord(data.preferences) ? data.preferences : null,
    partial: false,
  };
}

/**
 * Replace what is stored with the backup. It all happens in one transaction, so
 * a row that can't be stored leaves the existing data exactly as it was.
 */
export async function restoreBackup(backup: ParsedBackup): Promise<void> {
  const targets = backupTables();
  await db.transaction("rw", targets, async () => {
    for (const table of targets) {
      const rows = backup.tables[table.name];
      if (!rows && backup.partial) continue;
      await table.clear();
      if (rows?.length) await table.bulkPut(rows);
    }
  });
  if (backup.preferences) replacePreferences(backup.preferences);
}
