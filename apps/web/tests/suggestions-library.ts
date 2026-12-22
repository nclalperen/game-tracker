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
  price?: number;
  priceTRY?: number;
  currencyCode?: string;
};

export type Rows = Record<string, object[]>;

/** A plan as the app stores it, with the first `done` sittings ticked. */
export const savedPlan = (id: string, minutes: number[], done = 0) => ({
  identityId: `id-${id}`,
  createdAtISO: "2026-01-05T20:00:00.000Z",
  updatedAtISO: "2026-01-05T20:00:00.000Z",
  doneCount: done,
  steps: minutes.map((value, n) => ({ minutes: value, done: n < done, dateSuggestion: "2026-01-05T20:00:00.000Z" })),
});

/** Puts rows into the app's own database. */
export async function putRows(page: Page, rows: Rows) {
  await page.evaluate(async (rows) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("game-tracker");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(Object.keys(rows), "readwrite");
    for (const [table, entries] of Object.entries(rows)) {
      for (const entry of entries) tx.objectStore(table).put(entry);
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, rows);
}

/** Opens the app with its empty library. */
export async function openEmptyApp(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
  // The heading can appear before the app has created its database.
  await expect
    .poll(() => page.evaluate(async () => (await indexedDB.databases()).map((info) => info.name)))
    .toContain("game-tracker");
}

/** Adds games, and any other rows, to the app's library, then opens Suggestions. */
export async function openSuggestions(page: Page, games: Game[], extra: Rows = {}) {
  await openEmptyApp(page);
  const identityOf = (game: Game) => game.identityId ?? `id-${game.id}`;
  await putRows(page, {
    identities: games.map((game) => ({
      id: identityOf(game),
      title: game.title,
      platform: "PC",
      ttbMedianMainH: game.hoursToBeat,
      ocScore: game.critic,
    })),
    library: games.map((game) => ({
      id: game.id,
      identityId: identityOf(game),
      memberId: game.memberId ?? "everyone",
      status: game.status,
      acquiredAt: game.acquiredAt,
      installed: game.installed,
      installPath: game.installPath,
      price: game.price,
      priceTRY: game.priceTRY,
      currencyCode: game.currencyCode,
      playtimeForeverMin: game.playedMinutes,
      lastPlayedAtISO: game.daysAgo == null ? null : new Date(Date.now() - game.daysAgo * 86_400_000).toISOString(),
    })),
    ...extra,
  });
  await page.goto("/suggestions");
  await expect(page.getByRole("heading", { level: 1, name: "What should I play next?" })).toBeVisible();
}
