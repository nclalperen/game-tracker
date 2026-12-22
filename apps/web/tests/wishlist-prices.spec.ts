import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";
import { openEmptyApp, putRows, type Rows } from "./suggestions-library";

const CELESTE = 504230;
const CYBERPUNK = 1091500;
const OWNED = 620;

/** Stands in for the desktop side: Steam's answer per region and game, in hundredths. */
async function mockSteam(page: Page) {
  await page.addInitScript(() => {
    const prices: Record<string, Record<number, number>> = {
      tr: { 504230: 237, 1091500: 1349, 620: 499 },
      us: { 504230: 1999, 1091500: 5999, 620: 999 },
    };
    const asked: string[] = [];
    let beforeAnswer = async () => {};
    Object.assign(window, {
      __asked: asked,
      __beforeAnswer: (wait: () => Promise<void>) => (beforeAnswer = wait),
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: { appid: number; region?: string; cc?: string }) => {
          if (command === "steam_get_price") {
            asked.push(`${args.region} ${args.appid}`);
            await beforeAnswer();
            const final = prices[args.region!][args.appid];
            return { appid: args.appid, currency: "USD", initial: final, final_: final, discount_percent: 0 };
          }
          if (command === "steam_get_wishlist") {
            return [{ appid: 504230, title: "Celeste", currency: "USD", initial: 1999, final_price: 111, discount_percent: 94 }];
          }
          if (command.startsWith("plugin:")) return null;
          throw `${command} is not mocked`;
        },
      },
    });
  });
}

const asked = (page: Page) => page.evaluate(() => (window as unknown as { __asked: string[] }).__asked);

const ADDED = "2025-11-02T10:00:00.000Z";
const wish = (id: number, appid: number, title: string, final: number, source = "user") => ({
  id, appid, title, source, addedAtISO: ADDED, priority: id, notes: `note ${id}`, platform: "PC",
  currency: "USD", initial: final, final, discountPercent: 10, saleEndISO: ADDED, lastFetchedISO: ADDED,
});

/** What the older version left: some amounts in cents, some in whole units, and prices that were paid. */
const OLD_ROWS: Rows = {
  settings: [{ key: "steam.region", value: "tr" }],
  identities: [
    { id: "euro", title: "Euro Game", platform: "PC", appid: OWNED },
    { id: "lira", title: "Lira Game", platform: "PC" },
    { id: "none", title: "Plain Game", platform: "PC" },
  ],
  library: [
    { id: "euro", identityId: "euro", status: "Owned", price: 12.5, priceTRY: 12.5, currencyCode: "EUR" },
    { id: "lira", identityId: "lira", status: "Owned", price: 299.9, priceTRY: 299.9, currencyCode: "TRY" },
    { id: "none", identityId: "none", status: "Owned", price: 7, priceTRY: 7 },
  ],
  steamPrices: [{ appid: CELESTE, currency: "USD", initial: 499, final: 499, discountPercent: 0, lastFetchedISO: ADDED }],
  wishlists: [
    wish(1, CELESTE, "Celeste", 499),
    wish(2, CYBERPUNK, "Cyberpunk 2077", 13),
    wish(3, CYBERPUNK, "Cyberpunk 2077", 13, "steam"),
    wish(4, OWNED, "Euro Game", 5),
  ],
};

/** Leaves the database as the older version would, without the marker of the one-time step, and starts the app. */
async function startOnOldProfile(page: Page) {
  await openEmptyApp(page);
  await expect.poll(async () => (await dumpStores(page)).settings.map((row) => row.key)).toContain("steamPrices.inCents");
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.settings.delete("steamPrices.inCents");
  });
  await putRows(page, OLD_ROWS);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

const EMPTIED = (OLD_ROWS.wishlists as object[]).map((item) => ({
  ...item, currency: null, initial: null, final: null, discountPercent: null, saleEndISO: null,
}));

const paid = async (page: Page) =>
  (await dumpStores(page)).library.map((row) => [row.id, row.price, row.priceTRY, row.currencyCode ?? null]);
const PAID = [["euro", 12.5, 12.5, "EUR"], ["lira", 299.9, 299.9, "TRY"], ["none", 7, 7, null]];

const priceOnWishlist = (page: Page, title: string) =>
  page.getByRole("row").filter({ hasText: title }).getByRole("cell").nth(2);

async function openWishlist(page: Page, prices: Record<string, string>) {
  await page.goto("/wishlist");
  for (const [title, price] of Object.entries(prices)) await expect(priceOnWishlist(page, title)).toHaveText(price);
}

async function updatePrices(page: Page, count: number) {
  await page.goto("/settings#sources");
  await page.getByRole("button", { name: "Update Steam prices" }).click();
  await expect(page.getByText(`Finished. Updated prices for ${count} games.`)).toBeVisible();
}

test("wishlist prices from an older version go once, and Update Steam prices brings the region's own", async ({ page }) => {
  await mockSteam(page);
  await startOnOldProfile(page);
  await openWishlist(page, { Celeste: "-", "Cyberpunk 2077": "-", "Euro Game": "-" });
  expect((await dumpStores(page)).wishlists).toEqual(EMPTIED);
  expect(await paid(page)).toEqual(PAID);
  await page.goto("/deals");
  await expect(page.getByText("Cyberpunk 2077")).toBeVisible();
  await expect(page.getByText(/0\.13|4\.99/)).toHaveCount(0);

  await updatePrices(page, 3);
  // One question per game, also for the one that is on the wishlist twice or in the library too.
  expect(await asked(page)).toEqual([`tr ${OWNED}`, `tr ${CELESTE}`, `tr ${CYBERPUNK}`]);
  await openWishlist(page, { Celeste: "$2.37", "Cyberpunk 2077": "$13.49", "Euro Game": "$4.99" });
  const kept = (rows: object[]) =>
    (rows as Record<string, unknown>[]).map((row) => [row.id, row.title, row.notes, row.priority, row.addedAtISO]);
  expect(kept((await dumpStores(page)).wishlists)).toEqual(kept(EMPTIED));

  await page.goto("/settings#steam");
  await expect(page.getByLabel("Region")).toHaveValue("tr");
  await page.getByLabel("Region").selectOption("us");
  await expect.poll(async () => (await dumpStores(page)).wishlists.map((row) => row.final)).toEqual([null, null, null, null]);
  await updatePrices(page, 3);
  await openWishlist(page, { Celeste: "$19.99", "Cyberpunk 2077": "$59.99", "Euro Game": "$9.99" });
  expect(await paid(page)).toEqual(PAID);
});

test("a backup from an older version comes back without its wishlist prices", async ({ page }) => {
  await openEmptyApp(page);
  await page.goto("/settings#keys");
  await expect(page.getByRole("button", { name: "Restore a backup" })).toBeVisible();
  const backup = {
    format: "game-tracker-backup",
    formatVersion: 1,
    schemaVersion: 16,
    createdAtISO: ADDED,
    tables: OLD_ROWS,
    preferences: {},
  };
  await page.getByLabel("Backup file").setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  const reloaded = page.waitForEvent("load");
  await page.getByRole("dialog").getByRole("button", { name: /restore$/i }).click();
  await reloaded;
  await expect(page.getByRole("status").filter({ hasText: "Backup restored" })).toBeVisible();
  const stores = await dumpStores(page);
  expect(stores.wishlists).toEqual(EMPTIED);
  expect(stores.steamPrices).toEqual([]);
  expect(await paid(page)).toEqual(PAID);
});

test("Update Steam prices drops a wishlist answer for a region that was changed meanwhile", async ({ page }) => {
  await mockSteam(page);
  await openEmptyApp(page);
  await putRows(page, { settings: [{ key: "steam.region", value: "tr" }], wishlists: [wish(1, CELESTE, "Celeste", 237)] });
  await page.goto("/settings#sources");
  await page.evaluate(async () => {
    const { setSteamRegion } = await import(/* @vite-ignore */ "/src/state/steamRegion.ts" as string);
    (window as any).__beforeAnswer(() => setSteamRegion("us"));
  });
  await page.getByRole("button", { name: "Update Steam prices" }).click();
  await expect(page.getByText("Finished. Updated prices for 0 games.")).toBeVisible();
  const stores = await dumpStores(page);
  expect(stores.wishlists).toMatchObject([{ title: "Celeste", final: null, currency: null }]);
  expect(stores.steamPrices).toEqual([]);
});

test("a wishlist sync after Update Steam prices still brings its newer price", async ({ page }) => {
  await mockSteam(page);
  await openEmptyApp(page);
  await putRows(page, {
    settings: [{ key: "steam.region", value: "tr" }, { key: "steam.myId", value: "76561190000000001" }],
    identities: [{ id: "other", title: "Other", platform: "PC" }],
    library: [{ id: "other", identityId: "other", status: "Owned" }],
    wishlists: [wish(1, CELESTE, "Celeste", 500, "steam")],
  });
  await page.goto("/settings#sources");
  await page.getByRole("button", { name: "Update Steam prices" }).click();
  await expect(page.getByText("Finished. Updated prices for 1 game.")).toBeVisible();
  await openWishlist(page, { Celeste: "$2.37" });

  await page.goto("/");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("button", { name: "Sync wishlist" }).click();
  await expect(page.getByText("Synced 1 items")).toBeVisible();
  await openWishlist(page, { Celeste: "$1.11" });
});

test("the Wishlist page says where prices are refreshed", async ({ page }) => {
  await openEmptyApp(page);
  await page.goto("/wishlist");
  await expect(page.getByText("To refresh every price, press Update Steam prices in Settings.")).toBeVisible();
  await page.getByRole("link", { name: "Settings", exact: true }).last().click();
  await expect(page.getByRole("button", { name: "Update Steam prices" })).toBeVisible();
});
