import type { Identity, LibraryItem, Status } from "@tracker/core";
import "@/index.css";
import "@/state/theme";
import { db, type SessionEntry } from "@/db";
import { GAMES } from "./games";

const DAY_MS = 86_400_000;
const PLATFORMS: Record<string, string> = { PlayStation: "PlayStation", Nintendo: "Switch" };

const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();
const numberOr = (text: string) => (text ? Number(text) : undefined);

function parseGame(line: string, index: number): { identity: Identity; item: LibraryItem } {
  const [title, appid, status, played, hours, score, price, store] = line.split("|");
  const id = `sample-${index}`;
  return {
    identity: {
      id,
      title,
      platform: (PLATFORMS[store] ?? "PC") as Identity["platform"],
      appid: appid === "none" ? undefined : Number(appid),
      ttbMedianMainH: numberOr(hours),
      mcScore: numberOr(score),
      criticScoreSource: score ? "metacritic" : undefined,
    },
    item: {
      id,
      identityId: id,
      accountId: store === "Steam" ? "steam" : undefined,
      memberId: "you",
      status: status as Status,
      price: Number(price),
      currencyCode: "TRY",
      playtimeForeverMin: Number(played) * 60 || undefined,
      lastPlayedAtISO: Number(played) ? daysAgo(status === "Playing" ? 1 + (index % 9) : 90 + index) : undefined,
      // Games in progress are on this computer, so they offer Play instead of Install.
      installed: status === "Playing",
      acquiredAt: daysAgo(30 + ((index * 37) % 900)),
    },
  };
}

function sessionsFor(identityId: string): SessionEntry[] {
  return [
    [2, 110],
    [4, 85],
    [8, 125],
  ].map(([days, minutes], index) => ({
    id: `${identityId}-session-${index}`,
    exe: "game.exe",
    identityId,
    startedAt: daysAgo(days),
    endedAt: daysAgo(days),
    durationMs: minutes * 60_000,
  }));
}

async function loadSample(kind: "full" | "empty") {
  const own = await db.identities.filter(({ id }) => !id.startsWith("sample-")).count();
  if (own) {
    throw new Error(
      `This address already holds ${own.toLocaleString()} of your own games, so nothing was changed. Start the app on another port and open this page there.`,
    );
  }
  const games = kind === "full" ? GAMES.split("\n").map(parseGame) : [];
  const playing = games.filter(({ item }) => item.status === "Playing");
  await db.transaction("rw", [db.members, db.accounts, db.identities, db.library, db.sessions], async () => {
    await Promise.all([db.identities.clear(), db.library.clear(), db.sessions.clear()]);
    await db.members.bulkPut([
      { id: "everyone", name: "Everyone" },
      { id: "you", name: "You" },
    ]);
    await db.accounts.bulkPut([{ id: "steam", platform: "PC", label: "Steam" }]);
    await db.identities.bulkPut(games.map(({ identity }) => identity));
    await db.library.bulkPut(games.map(({ item }) => item));
    await db.sessions.bulkPut(playing.flatMap(({ identity }) => sessionsFor(identity.id)));
  });
  location.assign("/");
}

document.addEventListener("click", (event) => {
  const kind = (event.target as HTMLElement).dataset.sample;
  if (kind !== "full" && kind !== "empty") return;
  loadSample(kind).catch((error: unknown) => {
    document.getElementById("message")!.textContent = error instanceof Error ? error.message : String(error);
  });
});
