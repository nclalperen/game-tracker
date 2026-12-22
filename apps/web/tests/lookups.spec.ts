import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";

type Options = { openCriticKey?: boolean };

/** Stand in for the desktop side: every Steam price is 59.99 USD, and OpenCritic refuses its key. */
async function mockDesktop(page: Page, { openCriticKey = false }: Options = {}) {
  await page.route("https://api.rawg.io/**", (route) => route.fulfill({ status: 401, json: {} }));
  await page.addInitScript((openCriticKey) => {
    const calls: string[] = [];
    const key = (set: boolean) => ({ set, hint: null, source: set ? "store" : null });
    const commands: Record<string, () => unknown> = {
      secrets_status: () => ({ rawg: key(false), steam: key(false), opencritic: key(openCriticKey) }),
      secrets_read: () => {
        throw { code: "missing_key", provider: "rawg", message: "Add your RAWG key in Settings first." };
      },
      sessions_supported_cmd: () => false,
      get_steam_price_try: () => ({ price: 59.99, currency: "USD" }),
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
  }, openCriticKey);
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
    10: [5999, 5999, 0, "USD"],
    20: [5999, 5999, 0, "USD"],
    30: [999, 499, 50, "USD"],
    40: [5999, 5999, 0, "USD"],
    50: [5999, 5999, 0, "USD"],
  });
});

test("Update Steam prices keeps the price you paid and stores today's price in cents", async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/settings#sources");
  await addGames(page, [
    { id: "paid", appid: 10, price: 12.5, currencyCode: "EUR" },
    { id: "unpriced", appid: 20 },
    { id: "on-sale", appid: 30, price: 5, currencyCode: "USD" },
    { id: "not-on-steam" },
  ]);
  await storeSteamPrice(page, { appid: 30, initial: 11998, final: 5999, discountPercent: 50 });
  await updateButton(page, "Steam prices").click();
  await expect(page.getByText("Finished. Updated prices for 3 games.")).toBeVisible();

  expect(await paid(page)).toEqual({
    paid: [12.5, 12.5, "EUR"],
    unpriced: [59.99, 59.99, "USD"],
    "on-sale": [5, 5, "USD"],
    "not-on-steam": [null, null, null],
  });
  expect(await steamPrices(page)).toEqual({
    10: [5999, 5999, 0, "USD"],
    20: [5999, 5999, 0, "USD"],
    30: [11998, 5999, 50, "USD"],
  });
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
