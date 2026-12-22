import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";
import { openEmptyApp, putRows } from "./suggestions-library";

type Desktop = {
  /** What Steam answers per game: hundredths, null for "no price", or "error". Other games get `otherwise`. */
  steam?: Record<number, number | null | "error">;
  otherwise?: number | "error";
  /** From this question on nothing is reached any more. */
  goneAfter?: number;
  openCritic?: number;
};

/** Stands in for the desktop side. Like the real Steam it knows no country "eu" and answers in dollars. */
async function mockDesktop(page: Page, desktop: Desktop) {
  await page.addInitScript(({ steam = {}, otherwise = "error", goneAfter = Infinity, openCritic }: Desktop) => {
    const asked: string[] = [];
    const ask = (question: string) => {
      asked.push(question);
      if (asked.length > goneAfter) throw "error sending request";
    };
    const key = (set: boolean) => ({ set, hint: null, source: set ? "store" : null });
    Object.assign(window, {
      __asked: asked,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: { appid: number; region?: string; cc?: string; title?: string }) => {
          if (command.startsWith("plugin:")) return null;
          if (command === "secrets_status") return { rawg: key(false), steam: key(false), opencritic: key(true) };
          if (command === "get_opencritic_score") {
            ask(args.title!);
            return openCritic;
          }
          const country = args?.region ?? args?.cc;
          if (!country) throw `${command} is not mocked`;
          ask(`${command} ${country}`);
          const currency = country === "fr" ? "EUR" : "USD";
          if (command === "steam_get_wishlist") {
            return [{ appid: 20, title: "Wished", currency, initial: 1500, final_price: 1500, discount_percent: 0 }];
          }
          const final = args.appid in steam ? steam[args.appid] : otherwise;
          if (final === "error") throw "error sending request";
          if (final === null) return null;
          if (command === "get_steam_price_try") return { price: final / 100, currency };
          return { appid: args.appid, currency, initial: final, final_: final, discount_percent: 0 };
        },
      },
    });
  }, desktop);
}

const asked = (page: Page) => page.evaluate(() => (window as unknown as { __asked: string[] }).__asked);

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();

const steamPrice = (appid: number, initial: number, final: number, days: number, currency = "USD") => ({
  appid, currency, initial, final, discountPercent: Math.round(100 - (final / initial) * 100), lastFetchedISO: daysAgo(days),
});
const wish = (appid: number, title: string, initial: number, final: number, days: number, more: object = {}) => {
  const { lastFetchedISO, ...amounts } = steamPrice(appid, initial, final, days);
  return { ...amounts, title, source: "steam", addedAtISO: daysAgo(90), notes: "mine", saleEndISO: null, lastFetchedISO, ...more };
};

/** Library games with the Steam numbers 1, 2, 3 and so on, each paid for. */
const paidGames = (count: number, id = (n: number) => `game-${n}`) => ({
  identities: Array.from({ length: count }, (_, n) => ({ id: id(n + 1), title: `Zzyx ${n + 1}`, platform: "PC", appid: n + 1 })),
  library: Array.from({ length: count }, (_, n) => ({
    id: id(n + 1), identityId: id(n + 1), status: "Owned", price: 12.5, priceTRY: 12.5, currencyCode: "USD",
  })),
});

const paid = async (page: Page) =>
  (await dumpStores(page)).library.map((row) => [row.id, row.price ?? null, row.priceTRY ?? null, row.currencyCode ?? null]);
const saved = async (page: Page) =>
  Object.fromEntries((await dumpStores(page)).steamPrices.map((row) => [row.appid, [row.final, row.currency]]));

async function press(page: Page, button: string) {
  await page.goto("/settings#sources");
  await page.getByRole("button", { name: button }).click();
}

test("Update Steam prices removes a price Steam no longer has, and keeps it where the question failed", async ({ page }) => {
  await mockDesktop(page, { steam: { 1: null, 2: "error", 3: 500, 4: null } });
  await openEmptyApp(page);
  await putRows(page, {
    ...paidGames(3),
    steamPrices: [1, 2, 3].map((appid) => steamPrice(appid, 2000, 2000, 45)),
    wishlists: [
      wish(1, "Zzyx 1", 2000, 1000, 45, { saleEndISO: daysAgo(30) }),
      wish(2, "Zzyx 2", 2000, 1000, 45),
      wish(3, "Zzyx 3", 2000, 1000, 45, { saleEndISO: daysAgo(30) }),
      wish(4, "Zzyx 4", 2000, 1000, 45),
    ],
  });
  const before = await paid(page);
  await press(page, "Update Steam prices");
  await expect(page.getByRole("status")).toHaveText(
    "Finished. Updated prices for 3 games. 1 game was not updated, because Steam did not answer. Try again later.",
  );
  expect(await saved(page)).toEqual({ 2: [2000, "USD"], 3: [500, "USD"] });
  expect(await paid(page)).toEqual(before);
  const gone = { currency: null, initial: null, final: null, discountPercent: null, saleEndISO: null, notes: "mine" };
  expect((await dumpStores(page)).wishlists).toMatchObject([
    { appid: 1, title: "Zzyx 1", ...gone },
    { appid: 2, final: 1000, discountPercent: 50 },
    { appid: 3, final: 500, discountPercent: 0, saleEndISO: null },
    { appid: 4, title: "Zzyx 4", ...gone },
  ]);
});

test("Update Steam prices stops after 5 games without an answer, and empties nothing", async ({ page }) => {
  await mockDesktop(page, {});
  await openEmptyApp(page);
  await putRows(page, { ...paidGames(40), steamPrices: [steamPrice(1, 2000, 2000, 45)] });
  await press(page, "Update Steam prices");
  await expect(page.getByRole("alert")).toHaveText(
    "Steam could not be reached. Check your internet connection and try again.",
  );
  expect(await asked(page)).toHaveLength(5);
  expect(await saved(page)).toEqual({ 1: [2000, "USD"] });
});

test("Update Steam prices names both numbers when Steam is gone halfway", async ({ page }) => {
  await mockDesktop(page, { otherwise: 500, goneAfter: 20 });
  await openEmptyApp(page);
  await putRows(page, paidGames(60));
  const before = await paid(page);
  await press(page, "Update Steam prices");
  await expect(page.getByRole("alert")).toHaveText(
    "Stopped. Updated prices for 20 games. 40 games were not updated, because Steam stopped answering. " +
      "Check your internet connection and try again.",
  );
  expect(await asked(page)).toHaveLength(25);
  expect(await paid(page)).toEqual(before);
});

test("an ended sale and an older price don't show in Deals or in the Wishlist", async ({ page }) => {
  await openEmptyApp(page);
  const inFiveDays = new Date(Date.now() + 5 * DAY).toISOString();
  await putRows(page, {
    // The import look-up and the details save a price here, without knowing when the sale ends.
    steamPrices: [steamPrice(1, 2000, 400, 45), steamPrice(3, 2000, 2000, 45)],
    wishlists: [
      wish(1, "Ended", 2000, 400, 45, { saleEndISO: daysAgo(30) }),
      wish(2, "Running", 2500, 1000, 1, { saleEndISO: inFiveDays }),
      wish(3, "Synced today", 2000, 500, 0),
      wish(4, "Fetched later", 3000, 3000, 2, { saleEndISO: daysAgo(30) }),
      // The entry the person made is from November, the one from the sync is from today.
      wish(5, "Twice", 2000, 1900, 45, { source: "user" }),
      wish(5, "Twice", 2000, 700, 0),
    ],
  });

  await page.goto("/deals");
  const card = (title: string) => page.getByRole("article").filter({ hasText: title });
  await expect(card("Running")).toContainText("-60%");
  await expect(card("Running")).toContainText("$10");
  await expect(card("Running")).toContainText("5d");
  await expect(card("Ended").locator("p.font-semibold")).toHaveText(["—", "—", "—", "—"]);
  await expect(card("Ended")).not.toContainText("%");
  await expect(card("Synced today")).toContainText("$5");
  await expect(card("Synced today")).toContainText("-75%");
  await expect(card("Fetched later")).toContainText("$30");
  await expect(card("Twice")).toContainText("$7");
  await expect(page.getByText("Ends soon")).toHaveCount(0);
  const titles = await page.getByRole("article").getByRole("heading").allInnerTexts();
  expect(titles.indexOf("Running")).toBeLessThan(titles.indexOf("Ended"));

  await page.goto("/wishlist");
  // Price, discount, value per hour, last synced, sale ends.
  const cells = (title: string) => page.getByRole("row").filter({ hasText: title }).getByRole("cell");
  await expect(cells("Running").nth(2)).toHaveText("$10");
  await expect(cells("Running").nth(6)).toHaveText("5d");
  await expect(cells("Ended").nth(2)).toHaveText("-");
  await expect(cells("Ended").nth(3)).toHaveText("—");
  await expect(cells("Ended").nth(6)).toHaveText("-");
  await expect(cells("Synced today").nth(2)).toHaveText("$5");
  await expect(cells("Synced today").nth(3)).toHaveText("-75%");
  await expect(cells("Fetched later").nth(2)).toHaveText("$30");
  await expect(cells("Twice").nth(2)).toHaveText("$7");
  const rows = await page.getByRole("row").allInnerTexts();
  expect(rows.findIndex((row) => row.includes("Running"))).toBeLessThan(rows.findIndex((row) => row.includes("Ended")));
});

/** OpenCritic 70, no score, and Metacritic 90. */
const SCORED = {
  identities: [
    { id: "oc", title: "Zzyx Open", platform: "PC", ocScore: 70, criticScoreSource: "opencritic" },
    { id: "none", title: "Zzyx None", platform: "PC" },
    { id: "mc", title: "Zzyx Meta", platform: "PC", mcScore: 90, criticScoreSource: "metacritic" },
  ],
  library: ["oc", "none", "mc"].map((id) => ({ id, identityId: id, status: "Owned" })),
};

async function updateCriticScores(page: Page) {
  await page.goto("/settings#sources");
  await page.getByRole("checkbox", { name: "OpenCritic" }).check();
  await page.getByRole("button", { name: "Update critic scores" }).click();
}

test("Update critic scores changes what the cards show, and leaves Metacritic alone", async ({ page }) => {
  await mockDesktop(page, { openCritic: 84.6 });
  await openEmptyApp(page);
  await putRows(page, SCORED);
  await updateCriticScores(page);
  await expect(page.getByRole("status")).toHaveText("Finished. Updated critic scores for 2 games.");
  await page.goto("/");
  const card = (title: string) => page.getByRole("article").filter({ hasText: title });
  await expect(card("Zzyx Open")).toContainText("OpenCritic 85");
  await expect(card("Zzyx None")).toContainText("OpenCritic 85");
  await expect(card("Zzyx Meta")).toContainText("Metacritic 90");
  await expect(card("Zzyx Meta")).not.toContainText("85");
});

test("Update critic scores stops when OpenCritic is gone, and names both numbers", async ({ page }) => {
  await mockDesktop(page, { openCritic: 85, goneAfter: 3 });
  await openEmptyApp(page);
  await putRows(page, paidGames(20));
  await updateCriticScores(page);
  await expect(page.getByRole("alert")).toHaveText(
    "Stopped. Updated critic scores for 3 games. 17 games were not updated, because OpenCritic stopped answering. " +
      "Check your key and connection.",
  );
  expect(await asked(page)).toHaveLength(8);
});

const EUROZONE = [{ key: "steam.region", value: "eu" }, { key: "steam.myId", value: "76561190000000001" }];

test("Eurozone asks Steam for a euro country everywhere", async ({ page }) => {
  await page.route("https://api.rawg.io/**", (route) => route.fulfill({ status: 401, json: {} }));
  await mockDesktop(page, { otherwise: 1234 });
  await openEmptyApp(page);
  const { identities, library } = paidGames(2);
  await putRows(page, { settings: EUROZONE, identities, library: [library[0], { ...library[1], price: undefined, priceTRY: undefined, currencyCode: undefined }] });

  await page.goto("/settings#sources");
  await page.evaluate(async () => {
    const { getEnrichmentRunner } = await import(/* @vite-ignore */ "/src/state/enrichmentRunner.ts" as string);
    const runner = getEnrichmentRunner();
    await runner.start([{ id: "game-2", identityId: "game-2", title: "Zzyx 2", appid: 2 }]);
    while (!runner.getSnapshot().finished) await new Promise((done) => setTimeout(done, 100));
  });
  expect((await asked(page)).filter((question) => question.includes("price"))).toEqual(["get_steam_price_try fr"]);
  expect(await paid(page)).toEqual([["game-1", 12.5, 12.5, "USD"], ["game-2", 12.34, 12.34, "EUR"]]);

  await press(page, "Update Steam prices");
  await expect(page.getByText("Finished. Updated prices for 2 games.")).toBeVisible();
  expect(new Set((await asked(page)).filter((question) => question.startsWith("steam_get_price")))).toEqual(new Set(["steam_get_price fr"]));
  expect(await saved(page)).toEqual({ 1: [1234, "EUR"], 2: [1234, "EUR"] });

  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.steamPrices.clear();
  });
  await page.goto("/");
  const card = page.getByRole("article").filter({ hasText: "Zzyx 1" });
  await card.getByRole("button", { name: "Zzyx 1", exact: true }).click();
  const details = page.getByRole("complementary", { name: "Zzyx 1 details" });
  await expect(details.locator("dl > div").filter({ hasText: "Price now" }).locator("dd")).toHaveText("€12.34");
  expect(new Set(await asked(page))).toEqual(new Set(["steam_get_price fr"]));

  await page.reload();
  await page.getByRole("button", { name: "Close details" }).click();
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("button", { name: "Sync wishlist" }).click();
  await expect(page.getByText("Synced 1 items")).toBeVisible();
  expect(await asked(page)).toEqual(["steam_get_wishlist fr"]);
  const stores = await dumpStores(page);
  expect(stores.wishlists).toMatchObject([{ appid: 20, final: 1500, currency: "EUR" }]);
  expect(stores.settings).toContainEqual({ key: "steam.region", value: "eu" });
});

for (const [region, kept] of [["eu", false], ["us", true]] as const) {
  test(`the first start ${kept ? "keeps" : "drops, once, the"} dollar prices saved for the region ${region}`, async ({ page }) => {
    await openEmptyApp(page);
    const marker = "steamPrices.eurozoneInEuros";
    await expect.poll(async () => (await dumpStores(page)).settings.map((row) => row.key)).toContain(marker);
    await page.evaluate(async (marker) => {
      const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
      await db.settings.delete(marker);
    }, marker);
    const amounts = { steamPrices: [steamPrice(1, 1999, 1999, 1)], wishlists: [wish(2, "Wished", 1999, 1999, 1, { id: 1 })] };
    await putRows(page, { settings: [{ key: "steam.region", value: region }], ...paidGames(1), ...amounts });
    const before = await dumpStores(page);

    const start = async () => {
      await page.reload();
      await expect(page.getByRole("article").filter({ hasText: "Zzyx 1" })).toBeVisible();
      return dumpStores(page);
    };
    const after = await start();
    expect(after.library).toEqual(before.library);
    expect(after.steamPrices).toEqual(kept ? before.steamPrices : []);
    const emptied = { currency: null, initial: null, final: null, discountPercent: null, saleEndISO: null };
    expect(after.wishlists).toEqual(before.wishlists.map((item) => (kept ? item : { ...item, ...emptied })));

    // Only once: what is fetched from now on stays.
    await putRows(page, amounts);
    expect((await start()).steamPrices).toEqual(before.steamPrices);
  });
}

/** What each button says, for games answered with "nothing new" (n) or not at all (f). */
for (const [button, source, stopped] of [
  ["Update Steam prices", "Steam", "Check your internet connection and try again."],
  ["Update critic scores", "OpenCritic", "Check your key and connection."],
] as const) {
  for (const [answers, tone, message] of [
    ["nnnnnfnnnnnn", "status", `Finished. Updated ${source === "Steam" ? "prices" : "critic scores"} for 0 games. Nothing needed updating for 11 games. 1 game was not updated, because ${source} did not answer. Try again later.`],
    ["nnnnffffffff", "alert", `Stopped. Updated ${source === "Steam" ? "prices" : "critic scores"} for 0 games. Nothing needed updating for 4 games. 8 games were not updated, because ${source} stopped answering. ${stopped}`],
    ["ffffffffffff", "alert", `${source} could not be reached. ${stopped}`],
  ] as const) {
    test(`${button} says what happened for ${answers}`, async ({ page }) => {
      await page.addInitScript((answers) => {
        const key = { set: true, hint: null, source: "store" };
        let turn = 0;
        Object.assign(window, {
          __TAURI_INTERNALS__: {
            transformCallback: () => 0,
            invoke: async (command: string) => {
              if (command.startsWith("plugin:")) return null;
              if (command === "secrets_status") return { rawg: key, steam: key, opencritic: key };
              if (command !== "steam_get_price" && command !== "get_opencritic_score") throw `${command} is not mocked`;
              if (answers[turn++] === "f") throw "error sending request";
              return null;
            },
          },
        });
      }, answers);
      await openEmptyApp(page);
      await putRows(page, paidGames(12));
      if (source === "OpenCritic") await updateCriticScores(page);
      else await press(page, button);
      await expect(page.getByRole(tone)).toHaveText(message);
    });
  }
}

test("a game that two members own is asked about once and counts once", async ({ page }) => {
  await mockDesktop(page, { otherwise: 500, openCritic: 85 });
  await openEmptyApp(page);
  const { identities, library } = paidGames(2);
  const copy = { id: "copy", identityId: "game-1", memberId: "two", status: "Owned" };
  await putRows(page, { identities, library: [...library, copy] });

  await press(page, "Update Steam prices");
  await expect(page.getByRole("status")).toHaveText("Finished. Updated prices for 2 games.");
  expect(await asked(page)).toHaveLength(2);
  // Each copy keeps what was paid for it, and the one without a price gets today's.
  expect((await paid(page)).sort()).toEqual([
    ["copy", 5, 5, "USD"], ["game-1", 12.5, 12.5, "USD"], ["game-2", 12.5, 12.5, "USD"],
  ]);

  await page.reload();
  await updateCriticScores(page);
  await expect(page.getByRole("status")).toHaveText("Finished. Updated critic scores for 2 games.");
  expect(await asked(page)).toEqual(["Zzyx 1", "Zzyx 2"]);
  expect((await dumpStores(page)).library.map((row) => row.ocScore)).toEqual([85, 85, 85]);
});

for (const [button, what, table] of [
  ["Update Steam prices", "prices", "steamPrices"],
  ["Update critic scores", "critic scores", "identities"],
] as const) {
  test(`${button} doesn't call an answer that can't be saved a missing answer`, async ({ page }) => {
    await mockDesktop(page, { otherwise: 500, openCritic: 85 });
    await openEmptyApp(page);
    await putRows(page, paidGames(7));
    await page.goto("/settings#sources");
    // Only the first game can be saved. The six after it don't end the run, as five without an answer would.
    await page.evaluate(async (table) => {
      const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
      let saves = 0;
      const save = () => {
        if (++saves > 1) throw new Error("disk full");
      };
      db[table].hook("creating", save);
      db[table].hook("updating", save);
    }, table);
    if (table === "identities") await page.getByRole("checkbox", { name: "OpenCritic" }).check();
    await page.getByRole("button", { name: button }).click();
    await expect(page.getByRole("status")).toHaveText(
      `Finished. Updated ${what} for 1 game. 6 games were not updated, because the app could not save the answer. Try again later.`,
    );
    expect(await asked(page)).toHaveLength(7);
    const stores = await dumpStores(page);
    expect(stores[table].filter((row) => row.final === 500 || row.ocScore === 85)).toHaveLength(1);
  });
}

test("the progress of Update critic scores counts only the games that are asked", async ({ page }) => {
  await mockDesktop(page, { openCritic: 85 });
  await page.addInitScript(() => {
    // Slow enough for every line to be shown, and each one is kept.
    type Invoke = (command: string, args: object) => Promise<unknown>;
    const desktop = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } }).__TAURI_INTERNALS__;
    const { invoke } = desktop;
    desktop.invoke = async (command, args) => {
      if (command === "get_opencritic_score") await new Promise((done) => setTimeout(done, 200));
      return invoke(command, args);
    };
    const lines = new Set<string>();
    Object.assign(window, { __lines: lines });
    new MutationObserver(() => {
      const line = document.querySelector('[aria-label="Update every game"] [role=status]')?.textContent;
      if (line?.includes(" of ")) lines.add(line);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await openEmptyApp(page);
  const { identities, library } = paidGames(5);
  await putRows(page, {
    identities: identities.map((game, index) => (index === 0 || index === 2 ? { ...game, mcScore: 90 } : game)),
    library: library.map((row, index) => (index === 4 ? { ...row, mcScore: 90 } : row)),
  });
  await updateCriticScores(page);
  await expect(page.getByRole("status")).toHaveText("Finished. Updated critic scores for 2 games.");
  expect(await asked(page)).toEqual(["Zzyx 2", "Zzyx 4"]);
  const lines = await page.evaluate(() => [...(window as unknown as { __lines: Set<string> }).__lines]);
  expect(lines).toEqual(["Updating critic scores: 1 of 2", "Updating critic scores: 2 of 2"]);
});
