import { expect, type Page } from "@playwright/test";

/** A game as the tests describe it; `putLibrary` turns it into database rows. */
export type Game = {
  id: string;
  title: string;
  status: string;
  hoursToBeat?: number;
  critic?: number;
  playedMinutes?: number;
  daysAgo?: number;
  acquiredAt?: string;
  memberId?: string;
  /** Copies of one game share this. */
  identityId?: string;
  installed?: boolean;
  installPath?: string;
};

/** Replaces the app's library, then opens Suggestions. */
export async function openSuggestions(page: Page, games: Game[]) {
  await page.addInitScript(() => window.localStorage.setItem("seeded-v2", "1"));
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
  // The heading can appear before the app has created its database.
  await expect
    .poll(() => page.evaluate(async () => (await indexedDB.databases()).map((info) => info.name)))
    .toContain("game-tracker");
  await page.evaluate(async (games) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("game-tracker");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(["identities", "library"], "readwrite");
    for (const game of games) {
      const identityId = game.identityId ?? `id-${game.id}`;
      tx.objectStore("identities").put({
        id: identityId,
        title: game.title,
        platform: "PC",
        ttbMedianMainH: game.hoursToBeat,
        ocScore: game.critic,
      });
      tx.objectStore("library").put({
        id: game.id,
        identityId,
        memberId: game.memberId ?? "everyone",
        status: game.status,
        acquiredAt: game.acquiredAt,
        installed: game.installed,
        installPath: game.installPath,
        playtimeForeverMin: game.playedMinutes,
        lastPlayedAtISO:
          game.daysAgo == null ? null : new Date(Date.now() - game.daysAgo * 86_400_000).toISOString(),
      });
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, games);
  await page.goto("/suggestions");
  await expect(page.getByRole("heading", { level: 1, name: "What should I play next?" })).toBeVisible();
}
