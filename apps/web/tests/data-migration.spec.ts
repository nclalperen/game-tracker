import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";

type OldStore = { name: string; keyPath: string | string[]; autoIncrement?: boolean; rows?: object[] };

/**
 * Build a database the way an older release left it, before the app has run.
 * Dexie multiplies its version numbers by ten for the browser.
 */
async function createOldDatabase(page: Page, version: number, stores: OldStore[]) {
  await page.route("**/blank.html", (route) => route.fulfill({ contentType: "text/html", body: "<p>blank</p>" }));
  await page.goto("/blank.html");
  await page.evaluate(
    ([version, stores]) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("game-tracker", version * 10);
        request.onupgradeneeded = () => {
          for (const { name, keyPath, autoIncrement, rows } of stores) {
            const store = request.result.createObjectStore(name, { keyPath, autoIncrement });
            for (const row of rows ?? []) store.put(row);
          }
        };
        request.onsuccess = () => {
          request.result.close();
          resolve();
        };
        request.onerror = () => reject(request.error);
      }),
    [version, stores] as const,
  );
}

async function openApp(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

const V15_STORES: OldStore[] = [
  ...["identities", "accounts", "members", "library", "rawgGames", "sessions"].map((name) => ({ name, keyPath: "id" })),
  ...["settings", "rawgLists"].map((name) => ({ name, keyPath: "key" })),
  { name: "steamProfiles", keyPath: "steamid" },
  ...["steamOwned", "steamAchievements", "steamRecent"].map((name) => ({ name, keyPath: ["steamid", "appid"] })),
  ...["steamApps", "steamPrices", "steamNews", "steamSchemas", "steamPlayerCounts"].map((name) => ({
    name,
    keyPath: "appid",
  })),
  ...["wishlists", "allyDigests", "allyLogs", "allyTranscripts", "plans"].map((name) => ({
    name,
    keyPath: "id",
    autoIncrement: true,
  })),
];

function v15With(rows: Record<string, object[]>): OldStore[] {
  return V15_STORES.map((store) => ({ ...store, rows: rows[store.name] }));
}

test("v15 to v16 copies prices and never invents a currency", async ({ page }) => {
  await createOldDatabase(
    page,
    15,
    v15With({
      identities: [{ id: "a", title: "Old Lira Game", platform: "PC" }],
      library: [
        { id: "lira", identityId: "a", status: "Owned", priceTRY: 299, currencyCode: "TRY" },
        { id: "euro", identityId: "a", status: "Owned", priceTRY: 19.99, currencyCode: "EUR" },
        { id: "unknown", identityId: "a", status: "Owned", priceTRY: 0 },
        { id: "none", identityId: "a", status: "Backlog", ocScore: 90 },
      ],
      plans: [{ id: 7, identityId: "a", createdAtISO: "2025-01-01T00:00:00.000Z", steps: [] }],
      sessions: [{ id: "s", exe: "game.exe", identityId: "a", startedAt: "2025-01-01T00:00:00.000Z" }],
    }),
  );
  await openApp(page);

  const stores = await dumpStores(page);
  expect(stores.library.sort((a, b) => String(a.id).localeCompare(String(b.id)))).toEqual([
    { id: "euro", identityId: "a", status: "Owned", price: 19.99, priceTRY: 19.99, currencyCode: "EUR" },
    { id: "lira", identityId: "a", status: "Owned", price: 299, priceTRY: 299, currencyCode: "TRY" },
    { id: "none", identityId: "a", status: "Backlog", ocScore: 90 },
    { id: "unknown", identityId: "a", status: "Owned", price: 0, priceTRY: 0 },
  ]);
  expect(stores.plans).toHaveLength(1);
  expect(stores.sessions).toHaveLength(1);
  expect(stores.apiKeys).toEqual([]);
});

test("the very first version upgrades all the way without losing a row", async ({ page }) => {
  await createOldDatabase(page, 1, [
    { name: "identities", keyPath: "id", rows: [{ id: "a", title: "First Game", platform: "PC" }] },
    { name: "accounts", keyPath: "id", rows: [{ id: "steam", label: "Steam", platform: "PC" }] },
    { name: "members", keyPath: "id", rows: [{ id: "me", name: "Me" }] },
    { name: "library", keyPath: "id", rows: [{ id: "l", identityId: "a", memberId: "me", status: "Playing", priceTRY: 50 }] },
  ]);
  await openApp(page);
  await expect(page.getByText("First Game").first()).toBeVisible();

  const stores = await dumpStores(page);
  expect(stores.identities).toMatchObject([{ id: "a", title: "First Game", platform: "PC" }]);
  expect(stores.accounts).toEqual([{ id: "steam", label: "Steam", platform: "PC" }]);
  expect(stores.members).toEqual([{ id: "me", name: "Me" }]);
  expect(stores.library).toMatchObject([{ id: "l", identityId: "a", status: "Playing", price: 50, priceTRY: 50 }]);
  expect(stores.library[0].currencyCode).toBeUndefined();
});

test("v3 moves the play time source to the game, and v4 keeps the stored currency", async ({ page }) => {
  await createOldDatabase(page, 3, [
    { name: "identities", keyPath: "id", rows: [{ id: "a", title: "Timed Game", platform: "PC" }] },
    { name: "accounts", keyPath: "id" },
    { name: "members", keyPath: "id" },
    {
      name: "library",
      keyPath: "id",
      rows: [
        { id: "l", identityId: "a", status: "Owned", ttbSource: "hltb", ttbMedianMainH: 12, priceTRY: 10, priceCurrency: "USD" },
      ],
    },
  ]);
  await openApp(page);

  const { identities, library } = await dumpStores(page);
  expect(identities).toMatchObject([{ id: "a", ttbSource: "hltb", ttbMedianMainH: 12 }]);
  expect(library).toMatchObject([{ id: "l", price: 10, priceTRY: 10, currencyCode: "USD" }]);
  expect(library[0]).not.toHaveProperty("ttbSource");
  expect(library[0]).not.toHaveProperty("priceCurrency");
});

test("v14 keeps saved explore pages under their new table", async ({ page }) => {
  const names = new Set(["wishlists", "allyDigests", "allyLogs", "allyTranscripts", "plans", "rawgLists"]);
  await createOldDatabase(page, 14, [
    ...V15_STORES.filter(({ name }) => !names.has(name)),
    {
      name: "rawgExplore",
      keyPath: "key",
      rows: [
        {
          key: "trending:1",
          page: 1,
          lastFetchedISO: "2025-01-01T00:00:00.000Z",
          results: [{ id: 5, slug: "five", name: "Five", genres: [{ name: "RPG" }] }],
        },
      ],
    },
  ]);
  await openApp(page);

  const stores = await dumpStores(page);
  expect(stores).not.toHaveProperty("rawgExplore");
  expect(stores.rawgLists).toMatchObject([
    { key: "trending:1", fetchedAtISO: "2025-01-01T00:00:00.000Z", items: [{ id: 5, title: "Five", genres: ["RPG"] }] },
  ]);
});

test("price and priceTRY stay equal, whichever one is written", async ({ page }) => {
  await openApp(page);
  const seen = await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    const read = async () => {
      const { price, priceTRY } = await db.library.get("x");
      return [price ?? null, priceTRY ?? null];
    };
    const base = { id: "x", identityId: "i", status: "Owned" };
    const steps: Record<string, unknown> = {};
    await db.library.add({ ...base, priceTRY: 10 });
    steps.addOld = await read();
    await db.library.update("x", { price: 20 });
    steps.updateNew = await read();
    await db.library.update("x", { priceTRY: 30 });
    steps.updateOld = await read();
    await db.library.put({ ...base, price: 40 });
    steps.putNew = await read();
    await db.library.bulkPut([{ ...(await db.library.get("x")), priceTRY: 50 }]);
    steps.putOldOverCopy = await read();
    await db.library.update("x", { status: "Beaten" });
    steps.unrelated = await read();
    await db.library.update("x", { priceTRY: undefined });
    steps.cleared = await read();
    return steps;
  });
  expect(seen).toEqual({
    addOld: [10, 10],
    updateNew: [20, 20],
    updateOld: [30, 30],
    putNew: [40, 40],
    putOldOverCopy: [50, 50],
    unrelated: [50, 50],
    cleared: [null, null],
  });
});

test("Steam prices from an older version are thrown away once, and new ones stay", async ({ page }) => {
  const row = { currency: "USD", initial: 20, final: 20, discountPercent: 0, lastFetchedISO: new Date().toISOString() };
  await createOldDatabase(
    page,
    16,
    [
      ...v15With({
        identities: [{ id: "a", title: "Old Game", platform: "PC", appid: 10 }],
        library: [{ id: "l", identityId: "a", status: "Owned", price: 12.5, priceTRY: 12.5, currencyCode: "EUR" }],
        settings: [{ key: "steam.region", value: "jp" }],
        steamPrices: [{ appid: 10, ...row }],
        steamNews: [{ appid: 10, items: [], lastFetchedISO: row.lastFetchedISO }],
      }),
      { name: "apiKeys", keyPath: "name" },
    ],
  );
  await openApp(page);
  const first = await dumpStores(page);
  expect(first.steamPrices).toEqual([]);
  expect(first.steamNews).toHaveLength(1);
  expect(first.library).toMatchObject([{ id: "l", price: 12.5, currencyCode: "EUR" }]);
  expect(first.settings).toContainEqual({ key: "steam.region", value: "jp" });

  await page.evaluate(async (price) => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.steamPrices.put(price);
  }, { appid: 20, ...row, initial: 2000, final: 2000 });
  await page.reload();
  await openApp(page);
  expect((await dumpStores(page)).steamPrices).toMatchObject([{ appid: 20, final: 2000 }]);
});
