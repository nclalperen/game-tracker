import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";
import { openEmptyApp, putRows } from "./suggestions-library";

const PRICES: Record<string, [string, number]> = { us: ["USD", 499], tr: ["USD", 237], jp: ["JPY", 57500] };

/** Stands in for a Steam whose prices differ per region. The first answer waits until the test lets it go. */
async function holdFirstAnswer(page: Page) {
  await page.addInitScript((prices) => {
    const asked: string[] = [];
    let letGo = () => {};
    const held = new Promise<void>((done) => (letGo = done));
    Object.assign(window, {
      __asked: asked,
      __letGo: () => letGo(),
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: { region?: string; cc?: string }) => {
          const region = args?.region ?? args?.cc;
          if (region && /price|wishlist/.test(command)) {
            asked.push(region);
            if (asked.length === 1) await held;
            const [currency, final] = prices[region];
            if (command === "get_steam_price_try") return { price: final / 100, currency };
            const price = { currency, initial: final * 4, final_: final, discount_percent: 75 };
            if (command === "steam_get_price") return price;
            return [{ ...price, appid: 10, title: "Zzyx Nowhere", final_price: final }];
          }
          if (command.startsWith("plugin:")) return null;
          throw `${command} is not mocked`;
        },
      },
    });
  }, PRICES);
}

const asked = (page: Page) => page.evaluate(() => (window as unknown as { __asked: string[] }).__asked);
const letGo = (page: Page) => page.evaluate(() => (window as unknown as { __letGo: () => void }).__letGo());

const setRegion = (page: Page, region: string) =>
  page.evaluate(async (region) => {
    const { setSteamRegion } = await import(/* @vite-ignore */ "/src/state/steamRegion.ts" as string);
    await setSteamRegion(region);
  }, region);

/** A library with one game that has no price, in region Turkey. */
async function openOneGame(page: Page) {
  await openEmptyApp(page);
  await putRows(page, {
    settings: [{ key: "steam.region", value: "tr" }, { key: "steam.myId", value: "76561190000000001" }],
    identities: [{ id: "game", title: "Zzyx Nowhere", platform: "PC", appid: 10 }],
    library: [{ id: "game", identityId: "game", status: "Backlog" }],
  });
}

const paid = async (page: Page) => (await dumpStores(page)).library.map((row) => row.price ?? null);
const saved = async (page: Page) => (await dumpStores(page)).steamPrices.map((row) => [row.final, row.currency]);

/** The first question went out for Turkey. Choose Japan before the answer arrives. */
async function changeRegionBeforeTheAnswer(page: Page) {
  await expect.poll(() => asked(page)).toEqual(["tr"]);
  await setRegion(page, "jp");
  await letGo(page);
}

test("Update Steam prices drops an answer for a region that was changed meanwhile", async ({ page }) => {
  await holdFirstAnswer(page);
  await openOneGame(page);
  await page.goto("/settings#sources");
  await page.getByRole("button", { name: "Update Steam prices" }).click();
  await changeRegionBeforeTheAnswer(page);
  await expect(page.getByText("Finished. Updated prices for 0 games.")).toBeVisible();
  expect(await saved(page)).toEqual([]);
  expect(await paid(page)).toEqual([null]);
});

test("the look-up after an import drops an answer for a region that was changed meanwhile", async ({ page }) => {
  await holdFirstAnswer(page);
  await openOneGame(page);
  await page.goto("/settings#sources");
  const lookUp = page.evaluate(async () => {
    const { getEnrichmentRunner } = await import(/* @vite-ignore */ "/src/state/enrichmentRunner.ts" as string);
    const runner = getEnrichmentRunner();
    await runner.start([{ id: "game", identityId: "game", title: "Zzyx Nowhere", appid: 10 }]);
    while (!runner.getSnapshot().finished) await new Promise((done) => setTimeout(done, 100));
  });
  await changeRegionBeforeTheAnswer(page);
  await lookUp;
  expect(await saved(page)).toEqual([]);
  expect(await paid(page)).toEqual([null]);
});

test("the details drop an answer for a region that was changed meanwhile", async ({ page }) => {
  await holdFirstAnswer(page);
  await openOneGame(page);
  await page.reload();
  const card = page.getByRole("article").filter({ hasText: "Zzyx Nowhere" });
  const details = page.getByRole("complementary", { name: "Zzyx Nowhere details" });
  await card.getByRole("button", { name: "Zzyx Nowhere", exact: true }).click();
  // Development mode asks twice. Only the first answer waits, so the second one is saved for Turkey.
  await expect.poll(() => asked(page)).toEqual(["tr", "tr"]);
  await expect.poll(() => saved(page)).toEqual([[237, "USD"]]);
  await setRegion(page, "jp");
  const now = details.locator("dl > div").filter({ hasText: "Price now" }).locator("dd");
  await expect(now).toHaveText("¥575, 75% off");
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.steamPrices.clear();
  });
  await letGo(page);
  await page.waitForTimeout(500); // Time to save an answer that should have been left out.
  expect(await saved(page)).toEqual([]);
  expect(await paid(page)).toEqual([null]);
});

test("a wishlist sync keeps the games but not the prices of a region that was changed meanwhile", async ({ page }) => {
  await holdFirstAnswer(page);
  await openOneGame(page);
  await page.reload();
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("button", { name: "Sync wishlist" }).click();
  await changeRegionBeforeTheAnswer(page);
  await expect(page.getByText("Synced 1 items")).toBeVisible();
  expect((await dumpStores(page)).wishlists).toMatchObject([
    { appid: 10, title: "Zzyx Nowhere", currency: null, initial: null, final: null, discountPercent: null },
  ]);
});

const steamPrice = (region: string) => {
  const [currency, final] = PRICES[region];
  return { appid: 10, currency, initial: final * 4, final, discountPercent: 75, lastFetchedISO: new Date().toISOString() };
};

test("a region change takes the old prices off the wishlist and Deals, and keeps what you paid", async ({ page }) => {
  await openEmptyApp(page);
  const now = new Date().toISOString();
  const { appid: _, ...amounts } = steamPrice("tr");
  await putRows(page, {
    settings: [{ key: "steam.region", value: "tr" }],
    identities: [{ id: "deal", title: "From Deals", platform: "PC", appid: 10 }, { id: "own", title: "Own", platform: "PC", appid: 30 }],
    library: [{ id: "own", identityId: "own", status: "Backlog", price: 2.37, currencyCode: "USD" }],
    steamPrices: [steamPrice("tr")],
    wishlists: [
      { ...amounts, appid: 10, title: "From Deals", source: "user", addedAtISO: now, saleEndISO: null, notes: null, priority: null },
      { ...amounts, appid: 20, title: "From a sync", source: "steam", addedAtISO: now, saleEndISO: now, notes: "mine", priority: 1 },
    ],
  });
  await page.goto("/deals");
  const deal = page.getByRole("article").filter({ hasText: "From Deals" });
  await expect(deal).toContainText("2.37");
  await expect(deal.getByRole("button", { name: "Wishlisted" })).toBeVisible();
  await page.goto("/wishlist");
  await expect(page.getByRole("cell", { name: /2\.37/ })).toHaveCount(2);

  await page.goto("/settings#steam");
  await expect(page.getByLabel("Region")).toHaveValue("tr");
  await page.getByLabel("Region").selectOption("us");
  await expect.poll(() => saved(page)).toEqual([]);
  for (const path of ["/deals", "/wishlist"]) {
    await page.goto(path);
    await expect(page.getByText("From a sync")).toBeVisible();
    await expect(page.getByText("From Deals")).toBeVisible();
    await expect(page.getByText(/2\.37|-75%/)).toHaveCount(0);
  }
  const stores = await dumpStores(page);
  expect(stores.wishlists.find((item) => item.appid === 20)).toMatchObject({ source: "steam", notes: "mine", priority: 1, addedAtISO: now });
  expect(stores.library).toMatchObject([{ price: 2.37, currencyCode: "USD" }]);

  await putRows(page, { steamPrices: [steamPrice("us")] });
  for (const path of ["/deals", "/wishlist"]) {
    await page.goto(path);
    await expect(page.getByText(/4\.99/)).toHaveCount(1);
  }
});

test("details opened again after a region change don't show the remembered price", async ({ page }) => {
  await page.route("https://api.rawg.io/**", (route) => route.fulfill({ json: { results: [] } }));
  await openOneGame(page);
  await putRows(page, { steamPrices: [steamPrice("tr")], apiKeys: [{ name: "rawg", value: "0123456789abcdef0123456789abcdef" }] });
  await page.reload();
  const card = page.getByRole("article").filter({ hasText: "Zzyx Nowhere" });
  const details = page.getByRole("complementary", { name: "Zzyx Nowhere details" });
  const title = card.getByRole("button", { name: "Zzyx Nowhere", exact: true });
  const price = details.locator("dl > div").filter({ hasText: "Price now" });
  await title.click();
  await expect(price).toContainText("2.37");
  await page.waitForTimeout(5000); // RAWG is asked three times, a second apart. After that the details are remembered.
  await title.click();
  await expect(price).toHaveCount(0);
  await setRegion(page, "us");
  await title.click();
  await expect(details.getByRole("combobox", { name: "Status" })).toBeVisible();
  await expect(details.getByText(/2\.37/)).toHaveCount(0);
});

test("Update Steam prices says when Steam can't be reached", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string) => {
          if (command.startsWith("plugin:")) return null;
          throw "HTTP error: error sending request";
        },
      },
    });
  });
  await openOneGame(page);
  await page.goto("/settings#sources");
  await page.getByRole("button", { name: "Update Steam prices" }).click();
  await expect(page.getByRole("alert")).toHaveText(/Steam could not be reached/);
  await expect(page.getByText(/Updated prices for/)).toHaveCount(0);
});
