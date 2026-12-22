import { db } from "@/db";
import type { Account, Identity, LibraryItem, Member } from "@tracker/core";

const SAMPLE_SOURCE = "sample";

const BASE_MEMBERS: Member[] = [
  { id: "everyone", name: "Everyone" },
  { id: "you", name: "You" },
];

const SAMPLE_ACCOUNT: Account = { id: "steam", platform: "PC", label: "Steam" };

const SAMPLE_IDENTITIES: Identity[] = [
  { id: "sample-hades", title: "Hades", platform: "PC", appid: 1145360, ttbMedianMainH: 20 },
  { id: "sample-ori", title: "Ori and the Will of the Wisps", platform: "Xbox", ttbMedianMainH: 12 },
  { id: "sample-celeste", title: "Celeste", platform: "Switch", ttbMedianMainH: 8 },
  { id: "sample-outer-wilds", title: "Outer Wilds", platform: "PC", appid: 753640, ttbMedianMainH: 17 },
];

const SAMPLE_LIBRARY: LibraryItem[] = [
  { id: "sample-hades", identityId: "sample-hades", accountId: "steam", memberId: "you", status: "Backlog", price: 24.99, currencyCode: "USD", ttbMedianMainH: 20 },
  { id: "sample-ori", identityId: "sample-ori", memberId: "everyone", status: "Playing", ttbMedianMainH: 12 },
  { id: "sample-celeste", identityId: "sample-celeste", memberId: "you", status: "Beaten", price: 19.99, currencyCode: "USD", ttbMedianMainH: 8 },
  { id: "sample-outer-wilds", identityId: "sample-outer-wilds", accountId: "steam", memberId: "you", status: "Backlog", ttbMedianMainH: 17 },
].map((row) => ({ ...row, source: SAMPLE_SOURCE }) as LibraryItem);

function announceChange() {
  // The library page has usually read the tables by now, so tell it to look again.
  window.dispatchEvent(new Event("gt:library-reload"));
}

/** Give a new library the members that imports file games under. */
export async function ensureSeed() {
  const added = await db.transaction("rw", db.members, async () => {
    if ((await db.members.count()) > 0) return false;
    await db.members.bulkPut(BASE_MEMBERS);
    return true;
  });
  if (added) announceChange();
}

/** Add a few example games. Only done when the user asks for them. */
export async function addSampleGames() {
  await db.transaction("rw", db.accounts, db.identities, db.library, async () => {
    if (!(await db.accounts.get(SAMPLE_ACCOUNT.id))) await db.accounts.add(SAMPLE_ACCOUNT);
    await db.identities.bulkPut(SAMPLE_IDENTITIES);
    await db.library.bulkPut(SAMPLE_LIBRARY);
  });
  announceChange();
}

export async function countSampleGames(): Promise<number> {
  return db.library.filter((row) => row.source === SAMPLE_SOURCE).count();
}

/** The user's own library. The example games are no match for an import, as they are removed again. */
export async function readOwnGames(): Promise<{ identities: Identity[]; library: LibraryItem[] }> {
  const [identities, rows] = await Promise.all([db.identities.toArray(), db.library.toArray()]);
  const library = rows.filter((row) => row.source !== SAMPLE_SOURCE);
  const used = new Set(library.map((row) => row.identityId));
  const samples = new Set(SAMPLE_IDENTITIES.map(({ id }) => id));
  return { identities: identities.filter(({ id }) => used.has(id) || !samples.has(id)), library };
}

/** Remove the example games. One that also has an entry of the user's own keeps its details. */
export async function removeSampleGames() {
  await db.transaction("rw", db.identities, db.library, db.plans, async () => {
    await db.library.filter((row) => row.source === SAMPLE_SOURCE).delete();
    for (const { id } of SAMPLE_IDENTITIES) {
      if ((await db.library.where("identityId").equals(id).count()) > 0) continue;
      await db.identities.delete(id);
      await db.plans.where("identityId").equals(id).delete();
    }
  });
  announceChange();
}
