import { useSyncExternalStore } from "react";
import type { Account, Identity, LibraryItem, Member, Status } from "@tracker/core";
import { db } from "@/db";

/** One library entry with the records it points to. */
export type Row = LibraryItem & {
  identity?: Identity;
  member?: Member;
  account?: Account;
  /** Steam's total or the sessions recorded here, whichever is longer. */
  playedMinutes: number;
};

/** What the saved values of a game are read from. */
export type SavedGame = LibraryItem & { identity?: Identity };

/** Every entry for the same game, shown as one card. */
export type GameGroup = {
  identityId: string;
  identity?: Identity;
  entries: Row[];
  /** The entry that speaks for the game: the one being played before the one finished. */
  best: Row;
};

export const STATUSES: Status[] = ["Playing", "Backlog", "Beaten", "Owned", "Abandoned", "Wishlist"];

const STATUS_PRIORITY: Status[] = ["Playing", "Backlog", "Owned", "Wishlist", "Beaten", "Abandoned"];

/** Sent on window by code outside the library page that changed the library. */
export const LIBRARY_CHANGED = "gt:library-reload";

type Library = { rows: Row[]; members: Member[]; loaded: boolean };

async function readLibrary(): Promise<Library> {
  const [identities, accounts, members, items, sessions] = await Promise.all([
    db.identities.toArray(),
    db.accounts.toArray(),
    db.members.toArray(),
    db.library.toArray(),
    db.sessions.toArray(),
  ]);
  const identityById = new Map(identities.map((identity) => [identity.id, identity]));
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const memberById = new Map(members.map((member) => [member.id, member]));
  const recordedMinutes = new Map<string, number>();
  for (const { identityId, durationMs } of sessions) {
    if (!identityId || !durationMs) continue;
    recordedMinutes.set(identityId, (recordedMinutes.get(identityId) ?? 0) + durationMs / 60_000);
  }
  return {
    members,
    loaded: true,
    rows: items.map((item) => ({
      ...item,
      identity: identityById.get(item.identityId),
      account: item.accountId ? accountById.get(item.accountId) : undefined,
      member: item.memberId ? memberById.get(item.memberId) : undefined,
      playedMinutes: Math.max(item.playtimeForeverMin ?? 0, recordedMinutes.get(item.identityId) ?? 0),
    })),
  };
}

let library: Library = { rows: [], members: [], loaded: false };
let latestRead = 0;
const listeners = new Set<() => void>();

/** Reads the database again and updates every view of the library. */
export async function reloadLibrary(): Promise<void> {
  const read = ++latestRead;
  try {
    const next = await readLibrary();
    if (read !== latestRead) return;
    library = next;
    listeners.forEach((listener) => listener());
  } catch (error) {
    console.error("Failed to read the library", error);
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The whole library, shared by the navigation and the library page. */
export function useLibrary(): Library {
  return useSyncExternalStore(subscribe, () => library);
}

/** The entry that speaks for a game with several copies. */
export function pickBest<T extends { status: Status }>(entries: T[]): T {
  return entries.reduce((best, entry) =>
    STATUS_PRIORITY.indexOf(entry.status) < STATUS_PRIORITY.indexOf(best.status) ? entry : best,
  );
}

/** Groups entries by game and keeps the order in which the games first appear. */
export function groupRows(rows: Row[]): GameGroup[] {
  const byIdentity = new Map<string, Row[]>();
  for (const row of rows) {
    const entries = byIdentity.get(row.identityId);
    if (entries) entries.push(row);
    else byIdentity.set(row.identityId, [row]);
  }
  return [...byIdentity].map(([identityId, entries]) => ({
    identityId,
    identity: entries[0].identity,
    entries,
    best: pickBest(entries),
  }));
}

export function hoursToBeat(row: SavedGame): number | null {
  return row.identity?.ttbMedianMainH ?? row.ttbMedianMainH ?? null;
}

export function criticScores(row: SavedGame): { openCritic: number | null; metacritic: number | null } {
  return {
    openCritic: row.identity?.ocScore ?? row.ocScore ?? null,
    metacritic: row.identity?.mcScore ?? row.mcScore ?? null,
  };
}

/** Hours still to play, or null when the length is unknown or the game is done with. */
export function hoursLeft(row: Row): number | null {
  const total = hoursToBeat(row);
  if (total == null || row.status === "Beaten" || row.status === "Abandoned") return null;
  const left = total - row.playedMinutes / 60;
  return left > 0 ? left : null;
}

/** How many games are on each shelf. The first entry, without a status, counts every game. */
export function countShelves(rows: Row[]): Array<{ status: Status | null; count: number }> {
  const count = (status: Status | null) =>
    new Set(rows.filter((row) => !status || row.status === status).map((row) => row.identityId)).size;
  return [null, ...STATUSES].map((status) => ({ status, count: count(status) }));
}
