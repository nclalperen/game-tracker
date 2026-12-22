import { useCallback, useEffect, useState } from "react";
import type { Account, Identity, LibraryItem, Member, Status } from "@tracker/core";
import { db } from "@/db";

/** One library entry with the records it points to. */
export type Row = LibraryItem & {
  identity?: Identity;
  member?: Member;
  account?: Account;
};

/** Every entry for the same game, shown as one card. */
export type GameGroup = {
  identityId: string;
  identity?: Identity;
  entries: Row[];
  /** The entry that speaks for the game: the one being played before the one finished. */
  best: Row;
};

export const STATUSES: Status[] = ["Backlog", "Playing", "Beaten", "Abandoned", "Wishlist", "Owned"];

const STATUS_PRIORITY: Status[] = ["Playing", "Backlog", "Owned", "Wishlist", "Beaten", "Abandoned"];

const LIBRARY_CHANGED = "gt:library-reload";

/** Tells every open library view to read the database again. */
export function notifyLibraryChanged() {
  window.dispatchEvent(new Event(LIBRARY_CHANGED));
}

async function readRows(): Promise<{ rows: Row[]; members: Member[] }> {
  const [identities, accounts, members, items] = await Promise.all([
    db.identities.toArray(),
    db.accounts.toArray(),
    db.members.toArray(),
    db.library.toArray(),
  ]);
  const identityById = new Map(identities.map((identity) => [identity.id, identity]));
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const memberById = new Map(members.map((member) => [member.id, member]));
  return {
    members,
    rows: items.map((item) => ({
      ...item,
      identity: identityById.get(item.identityId),
      account: item.accountId ? accountById.get(item.accountId) : undefined,
      member: item.memberId ? memberById.get(item.memberId) : undefined,
    })),
  };
}

/** The whole library, kept up to date after imports and edits. */
export function useLibraryRows() {
  const [rows, setRows] = useState<Row[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    const next = await readRows();
    setMembers(next.members);
    setRows(next.rows);
    setLoaded(true);
  }, []);

  useEffect(() => {
    const run = () => void reload().catch((error) => console.error("Failed to read the library", error));
    run();
    window.addEventListener(LIBRARY_CHANGED, run);
    return () => window.removeEventListener(LIBRARY_CHANGED, run);
  }, [reload]);

  return { rows, members, loaded, reload };
}

function pickBest(entries: Row[]): Row {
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

export function hoursToBeat(row: Row): number | null {
  return row.identity?.ttbMedianMainH ?? row.ttbMedianMainH ?? null;
}

export function criticScores(row: Row): { openCritic: number | null; metacritic: number | null } {
  return {
    openCritic: row.identity?.ocScore ?? row.ocScore ?? null,
    metacritic: row.identity?.mcScore ?? row.mcScore ?? null,
  };
}
