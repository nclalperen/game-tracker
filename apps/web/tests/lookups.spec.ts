import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";

type FullPrice = { currency: string; initial: number; final_: number; discount_percent: number };

type Options = { openCriticKey?: boolean; fullPrice?: FullPrice };

/** Stand in for the desktop side: every Steam price is 59.99 USD, and OpenCritic refuses its key. */
async function mockDesktop(page: Page, { openCriticKey = false, fullPrice }: Options = {}) {
  await page.route("https://api.rawg.io/**", (route) => route.fulfill({ status: 401, json: {} }));
  await page.addInitScript(([openCriticKey, fullPrice]) => {
    const calls: string[] = [];
    const key = (set: boolean) => ({ set, hint: null, source: set ? "store" : null });
    const commands: Record<string, () => unknown> = {
      secrets_status: () => ({ rawg: key(false), steam: key(false), opencritic: key(openCriticKey) }),
      secrets_read: () => {
        throw { code: "missing_key", provider: "rawg", message: "Add your RAWG key in Settings first." };
      },
      sessions_supported_cmd: () => false,
      get_steam_price_try: () => ({ price: 59.99, currency: "USD" }),
      steam_get_price: () => {
        if (!fullPrice) throw "Steam did not answer";
        return fullPrice;
      },
      hltb_search: () => {
        throw { code: "source_refused", provider: "hltb", message: "HowLongToBeat refused the request." };
      },
      get_opencritic_score: async () => {
        // Slower than the pause between two requests, so games that don't wait their turn show up.
        await new Promise((done) => setTimeout(done, 1200));
        if (!openCriticKey) {
          throw { code: "missing_key", provider: "opencritic", message: "Add your OpenCritic key in Settings first." };
        }
        throw "OpenCritic HTTP 403 Forbidden";
      },
    };
    Object.assign(window, {
      __mockCalls: calls,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string) => {
          calls.push(command);
          if (command in commands) return commands[command]();
          if (command.startsWith("plugin:")) return null;
          throw `${command} is not mocked`;
        },
      },
    });
  }, [openCriticKey, fullPrice] as const);
}

const timesAsked = (page: Page, name: string) =>
  page.evaluate(
    (name) => (window as unknown as { __mockCalls: string[] }).__mockCalls.filter((command) => command === name).length,
    name,
  );

type Game = { id: string; appid?: number; price?: number; currencyCode?: string };

async function addGames(page: Page, games: Game[]) {
  await page.evaluate(async (games) => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.identities.bulkPut(
      games.map(({ id, appid }) => ({ id, title: `Zzyx Nowhere ${id}`, platform: "PC", ...(appid ? { appid } : {}) })),
    );
    await db.library.bulkPut(
      games.map(({ id, price, currencyCode }) => ({ id, identityId: id, status: "Backlog", price, currencyCode })),
    );
  }, games);
}

/** Look up every game the way an import does. */
async function lookUpAll(page: Page) {
  await page.evaluate(async () => {
    const { getEnrichmentRunner } = await import(/* @vite-ignore */ "/src/state/enrichmentRunner.ts" as string);
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    const runner = getEnrichmentRunner();
    const games = await db.identities.toArray();
    await runner.start(games.map(({ id, title, appid }: any) => ({ id, identityId: id, title, appid })));
    while (!runner.getSnapshot().finished) await new Promise((done) => setTimeout(done, 100));
  });
}

const paid = async (page: Page) =>
  Object.fromEntries(
    (await dumpStores(page)).library.map((row) => [row.id, [row.price ?? null, row.priceTRY ?? null, row.currencyCode ?? null]]),
  );

const steamPrices = async (page: Page) =>
  Object.fromEntries(
    (await dumpStores(page)).steamPrices.map((row) => [row.appid, [row.initial, row.final, row.discountPercent, row.currency]]),
  );

async function storeSteamPrice(page: Page, row: { appid: number; initial: number; final: number; discountPercent: number }) {
  await page.evaluate(async (row) => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.steamPrices.put({ currency: "USD", lastFetchedISO: new Date().toISOString(), ...row });
  }, row);
}

const updateButton = (page: Page, what: string) => page.getByRole("button", { name: `Update ${what}` });

test("a look-up after an import keeps the price you paid and counts Steam prices in cents", async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/settings#sources");
  await addGames(page, [
    { id: "paid", appid: 10, price: 12.5, currencyCode: "EUR" },
    { id: "free", appid: 20, price: 0 },
    { id: "stored", appid: 30 },
    { id: "looked-up", appid: 40 },
    { id: "old-row", appid: 50 },
  ]);
  await storeSteamPrice(page, { appid: 30, initial: 999, final: 499, discountPercent: 50 });
  // Older versions saved this look-up in whole units.
  await storeSteamPrice(page, { appid: 50, initial: 9.99, final: 9.99, discountPercent: 0 });
  await lookUpAll(page);

  expect(await paid(page)).toEqual({
    paid: [12.5, 12.5, "EUR"],
    free: [0, 0, null],
    stored: [4.99, 4.99, "USD"],
    "looked-up": [59.99, 59.99, "USD"],
    "old-row": [59.99, 59.99, "USD"],
  });
  expect(await steamPrices(page)).toEqual({
    10: [null, 5999, null, "USD"],
    20: [null, 5999, null, "USD"],
    30: [999, 499, 50, "USD"],
    40: [null, 5999, null, "USD"],
    50: [null, 5999, null, "USD"],
  });
});

test("Update Steam prices keeps the price you paid and stores today's price in cents", async ({ page }) => {
  await mockDesktop(page, { fullPrice: { currency: "USD", initial: 11998, final_: 5999, discount_percent: 50 } });
  await page.goto("/settings#sources");
  await addGames(page, [
    { id: "paid", appid: 10, price: 12.5, currencyCode: "EUR" },
    { id: "unpriced", appid: 20 },
    { id: "on-sale", appid: 30, price: 5, currencyCode: "USD" },
    { id: "not-on-steam" },
  ]);
  await updateButton(page, "Steam prices").click();
  await expect(page.getByText("Finished. Updated prices for 3 games.")).toBeVisible();

  expect(await paid(page)).toEqual({
    paid: [12.5, 12.5, "EUR"],
    unpriced: [59.99, 59.99, "USD"],
    "on-sale": [5, 5, "USD"],
    "not-on-steam": [null, null, null],
  });
  expect(await steamPrices(page)).toEqual({
    10: [11998, 5999, 50, "USD"],
    20: [11998, 5999, 50, "USD"],
    30: [11998, 5999, 50, "USD"],
  });
});

const SALE = { currency: "USD", initial: 23996, final_: 5999, discount_percent: 75 };

const dealDiscount = (page: Page, appid: number) =>
  page.evaluate(async (appid) => {
    const { getDealView } = await import(/* @vite-ignore */ "/src/deals/derive.ts" as string);
    return (await getDealView(appid)).discountPercent;
  }, appid);

test("Update Steam prices stores the real discount, also over a row that says there is none", async ({ page }) => {
  await mockDesktop(page, { fullPrice: SALE });
  await page.goto("/settings#sources");
  await addGames(page, [{ id: "full-price", appid: 10 }, { id: "no-sale", appid: 20 }]);
  await storeSteamPrice(page, { appid: 10, initial: 23996, final: 23996, discountPercent: 0 });
  await storeSteamPrice(page, { appid: 20, initial: 5999, final: 5999, discountPercent: 0 });
  await updateButton(page, "Steam prices").click();
  await expect(page.getByText("Finished. Updated prices for 2 games.")).toBeVisible();

  const sale = [23996, 5999, 75, "USD"];
  expect(await steamPrices(page)).toEqual({ 10: sale, 20: sale });
  expect(await dealDiscount(page, 10)).toBe(75);
});

for (const [answer, fullPrice, row] of [
  ["the same price", SALE, [23996, 5999, 75, "USD"]],
  ["another region's price", { ...SALE, currency: "JPY" }, [null, 5999, null, "USD"]],
  ["an older price", { ...SALE, final_: 23996, discount_percent: 0 }, [null, 5999, null, "USD"]],
] as const) {
  test(`after a look-up the details ask for the discount and get ${answer}`, async ({ page }) => {
    await mockDesktop(page, { fullPrice });
    await page.goto("/settings#sources");
    await addGames(page, [{ id: "sale", appid: 10 }]);
    await lookUpAll(page);
    expect(await steamPrices(page)).toEqual({ 10: [null, 5999, null, "USD"] });
    expect(await dealDiscount(page, 10)).toBeNull();

    await page.goto("/");
    const card = page.getByRole("article").filter({ hasText: "Zzyx Nowhere sale" });
    const details = page.getByRole("complementary", { name: "Zzyx Nowhere sale details" });
    await card.getByRole("button", { name: "Zzyx Nowhere sale", exact: true }).click();
    const now = details.locator("dl > div").filter({ hasText: "Price now" });
    await expect(now.locator("dd")).toHaveText(/^\$59\.99(, 75% off)?$/);
    await expect.poll(() => timesAsked(page, "steam_get_price")).toBeGreaterThan(0);
    await page.waitForTimeout(300); // Time to store an answer that should have been left out.
    await expect.poll(() => steamPrices(page)).toEqual({ 10: row });
    expect(await dealDiscount(page, 10)).toBe(row[2]);
  });
}

/** Stand in for a Steam whose prices differ per region. The free game (30) has none. */
async function mockRegionalSteam(page: Page) {
  await page.addInitScript(() => {
    const asked: string[] = [];
    const prices: Record<string, [string, number]> = { us: ["USD", 499], tr: ["USD", 237], jp: ["JPY", 57500] };
    Object.assign(window, {
      __asked: asked,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: { appid: number; region: string; fresh?: boolean }) => {
          if (command === "get_steam_price_try" || command === "steam_get_price") {
            asked.push([command, args.appid, args.region, ...(args.fresh ? ["fresh"] : [])].join(" "));
            const [currency, final] = prices[args.region];
            if (args.appid === 30) return null;
            return command === "steam_get_price"
              ? { appid: args.appid, currency, initial: final * 4, final_: final, discount_percent: 75 }
              : { price: final / 100, currency };
          }
          if (command.startsWith("plugin:")) return null;
          throw `${command} is not mocked`;
        },
      },
    });
  });
}

const asked = (page: Page) => page.evaluate(() => (window as unknown as { __asked: string[] }).__asked.splice(0));

const setRegion = (page: Page, region: string) =>
  page.evaluate(async (value) => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.settings.put({ key: "steam.region", value });
  }, region);

test("every Steam price is asked for in the region from Settings, and only there", async ({ page }) => {
  await mockRegionalSteam(page);
  await page.goto("/settings#sources");
  await setRegion(page, "tr");
  await addGames(page, [{ id: "looked-up", appid: 10 }]);
  await lookUpAll(page);
  expect(await asked(page)).toEqual(["get_steam_price_try 10 tr"]);
  expect((await paid(page))["looked-up"]).toEqual([2.37, 2.37, "USD"]);

  await addGames(page, [{ id: "updated", appid: 20 }, { id: "free", appid: 30 }]);
  await updateButton(page, "Steam prices").click();
  await expect(page.getByText("Finished. Updated prices for 2 games.")).toBeVisible();
  expect((await asked(page)).sort()).toEqual([10, 20, 30].map((appid) => `steam_get_price ${appid} tr fresh`));
  expect(await steamPrices(page)).toEqual({ 10: [948, 237, 75, "USD"], 20: [948, 237, 75, "USD"] });
  expect((await paid(page)).updated).toEqual([2.37, 2.37, "USD"]);

  await addGames(page, [{ id: "opened", appid: 40 }]);
  await page.goto("/");
  const card = page.getByRole("article").filter({ hasText: "Zzyx Nowhere opened" });
  const details = page.getByRole("complementary", { name: "Zzyx Nowhere opened details" });
  await card.getByRole("button", { name: "Zzyx Nowhere opened", exact: true }).click();
  const now = details.locator("dl > div").filter({ hasText: "Price now" });
  await expect(now.locator("dd")).toHaveText("$2.37, 75% off");
  expect(new Set(await asked(page))).toEqual(new Set(["steam_get_price 40 tr"]));

  await page.getByRole("button", { name: "List", exact: true }).click();
  await page.getByRole("button", { name: "Edit Zzyx Nowhere free" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Zzyx Nowhere free" });
  await dialog.getByRole("button", { name: "Steam price", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("Steam has no price for this game.");
  expect(await asked(page)).toEqual(["get_steam_price_try 30 tr"]);
});

test("choosing another region drops the prices of the old one", async ({ page }) => {
  await mockRegionalSteam(page);
  await page.goto("/settings#steam");
  await addGames(page, [{ id: "game", appid: 10 }]);
  await storeSteamPrice(page, { appid: 10, initial: 499, final: 499, discountPercent: 0 });
  const region = page.getByLabel("Region");
  await region.selectOption("us");
  await region.selectOption("jp");
  await expect.poll(() => steamPrices(page)).toEqual({});

  await lookUpAll(page);
  expect((await paid(page)).game).toEqual([575, 575, "JPY"]);
  expect(await page.evaluate(() => localStorage.getItem("steam_cc"))).toBe("jp");
});

const THREE_GAMES = [{ id: "one" }, { id: "two" }, { id: "three" }];

test("a refused OpenCritic key is asked once per look-up", async ({ page }) => {
  await mockDesktop(page, { openCriticKey: true });
  await page.goto("/settings#sources");
  await addGames(page, THREE_GAMES);
  await page.getByRole("checkbox", { name: "OpenCritic" }).check();

  await lookUpAll(page);
  expect(await timesAsked(page, "get_opencritic_score")).toBe(1);

  await updateButton(page, "critic scores").click();
  await expect(page.getByRole("alert")).toContainText("OpenCritic refused your key");
  expect(await timesAsked(page, "get_opencritic_score")).toBe(2);
});

test("OpenCritic is not asked without a key", async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/settings#sources");
  await addGames(page, THREE_GAMES);
  await page.getByRole("checkbox", { name: "OpenCritic" }).check();

  await lookUpAll(page);
  await updateButton(page, "critic scores").click();
  await expect(page.getByRole("alert")).toContainText("Add your OpenCritic key");
  expect(await timesAsked(page, "get_opencritic_score")).toBe(0);
});

test("OpenCritic is not asked while it is switched off", async ({ page }) => {
  await mockDesktop(page, { openCriticKey: true });
  await page.goto("/settings#sources");
  await addGames(page, THREE_GAMES);
  await expect(page.getByRole("checkbox", { name: "OpenCritic" })).not.toBeChecked();

  await lookUpAll(page);
  await expect(updateButton(page, "critic scores")).toBeDisabled();
  expect(await timesAsked(page, "get_opencritic_score")).toBe(0);
});

test("the play time button says how to switch HowLongToBeat on", async ({ page }) => {
  await page.goto("/settings#sources");
  const hint = page.getByText(/switch on HowLongToBeat/);
  await expect(updateButton(page, "play times")).toBeDisabled();
  await expect(hint).toContainText("Where game info comes from");
  await page.getByRole("checkbox", { name: "HowLongToBeat" }).check();
  await expect(updateButton(page, "play times")).toBeEnabled();
  await expect(hint).toHaveCount(0);
});
