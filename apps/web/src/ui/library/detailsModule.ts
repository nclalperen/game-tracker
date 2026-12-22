/** Game details load on demand. These helpers reach into that chunk without pulling it into the page. */
const load = () => import("@/components/details/GameDetails");

export function prefetchGameDetails(identityId: string) {
  void load().then((mod) => mod.prefetchGameDetails(identityId), () => undefined);
}

export function invalidateGameDetails(identityId: string) {
  void load().then((mod) => mod.invalidateGameDetails(identityId), () => undefined);
}

export function resetSteamUser(steamId: string | null) {
  void load().then((mod) => mod.resetSteamUserIdCache(steamId), () => undefined);
}
