import {
  rankPlayNext,
  type Identity,
  type LibraryItem,
  type PlayCandidate,
  type RankOptions,
  type RankResult,
  type Status,
} from "@tracker/core";
import { db } from "@/db";

export type LibraryGame = { id: string; title: string; identity?: Identity; item: LibraryItem };
export type PlayLibrary = { candidates: PlayCandidate[]; gameById: Map<string, LibraryGame> };

function criticScore(identity: Identity | undefined, item: LibraryItem): number | null {
  const metacritic = identity?.mcScore ?? item.mcScore ?? null;
  const openCritic = identity?.ocScore ?? item.ocScore ?? null;
  return identity?.criticScoreSource === "metacritic" ? metacritic ?? openCritic : openCritic ?? metacritic;
}

/**
 * True only when the game's folder was found on this computer. The library's
 * `installed` flag alone is also set for any Steam game with playtime.
 */
function installedOrUnknown(item: LibraryItem): true | null {
  return item.installPath || item.installDir ? true : null;
}

function latest(a: string | null | undefined, b: string | null | undefined): string | null {
  const [first, second] = [Date.parse(a ?? ""), Date.parse(b ?? "")];
  if (Number.isNaN(first)) return b ?? null;
  return second > first ? b ?? null : a ?? null;
}

/** Reads everything the ranking needs from the app's own database. */
export async function loadPlayLibrary(): Promise<PlayLibrary> {
  const [items, identities, sessions] = await Promise.all([
    db.library.toArray(),
    db.identities.toArray(),
    db.sessions.toArray(),
  ]);
  const identityById = new Map(identities.map((identity) => [identity.id, identity] as const));

  // Sessions recorded by the desktop app are newer than the last Steam sync,
  // and the only play history that games from other stores have.
  const recorded = new Map<string, { minutes: number; lastISO: string | null }>();
  for (const session of sessions) {
    if (!session.identityId) continue;
    const seen = recorded.get(session.identityId);
    recorded.set(session.identityId, {
      minutes: (seen?.minutes ?? 0) + (session.durationMs ?? 0) / 60_000,
      lastISO: latest(seen?.lastISO, session.startedAt),
    });
  }

  const gameById = new Map<string, LibraryGame>();
  const candidates = items.map((item): PlayCandidate => {
    const identity = identityById.get(item.identityId);
    const title = identity?.title ?? "Untitled game";
    const session = recorded.get(item.identityId);
    gameById.set(item.id, { id: item.id, title, identity, item });
    return {
      id: item.id,
      // Two people can own the same game and be at different points in it.
      gameId: `${item.identityId}|${item.memberId ?? ""}`,
      title,
      status: item.status,
      playedMinutes: Math.max(item.playtimeForeverMin ?? 0, session?.minutes ?? 0),
      lastPlayedISO: latest(item.lastPlayedAtISO, session?.lastISO),
      hoursToBeat: identity?.ttbMedianMainH ?? item.ttbMedianMainH ?? null,
      criticScore: criticScore(identity, item),
      installed: installedOrUnknown(item),
      addedISO: item.acquiredAt ?? null,
      tags: identity?.mcGenres ?? [],
    };
  });
  return { candidates, gameById };
}

/** Ranks the library and shows each game once, even when several people own it. */
export function rankLibrary(library: PlayLibrary, options: RankOptions): RankResult {
  const { picks, leftOut } = rankPlayNext(library.candidates, options);
  const seen = new Set<string>();
  const once = ({ id }: { id: string }) => {
    const identityId = library.gameById.get(id)?.item.identityId ?? id;
    if (seen.has(identityId)) return false;
    seen.add(identityId);
    return true;
  };
  return { picks: picks.filter(once), leftOut: leftOut.filter(once) };
}

/** Changes a game's status, along with any copy the same person is also playing. */
export async function setGameStatus(game: LibraryGame, status: Status): Promise<void> {
  await db.library
    .where("identityId")
    .equals(game.item.identityId)
    .filter(
      (copy) => copy.id === game.id || (copy.memberId === game.item.memberId && copy.status === "Playing"),
    )
    .modify({ status });
}
