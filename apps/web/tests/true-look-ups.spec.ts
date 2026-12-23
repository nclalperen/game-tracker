import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";
import { openEmptyApp, putRows, type Rows } from "./suggestions-library";

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();

type RawgAnswer = { rating: number; rating_top: number; metacritic?: number | null };
type Desktop = {
  /** Steam's price for every game, or for each by its number. Without one Steam can't be reached. */
  steam?: { currency: string; price?: number; prices?: Record<number, number> };
  /** The hours on the HowLongToBeat website. */
  website?: number | null;
  /** OpenCritic's score for each title. */
  openCritic?: Record<string, number>;
  /** What RAWG has for each title. */
  rawg?: Record<string, RawgAnswer>;
};

/** Stands in for the desktop side and RAWG, and opens the app. No real service is asked. */
async function openApp(page: Page, { steam, website = null, openCritic, rawg = {} }: Desktop, rows: Rows) {
  const titles = Object.keys(rawg);
  await page.route("https://api.rawg.io/**", (route) => {
    const url = new URL(route.request().url());
    const number = Number(url.pathname.match(/\/games\/(\d+)$/)?.[1] ?? 0);
    const title = titles[number - 1];
    if (title) {
      return route.fulfill({ json: { id: number, slug: `r${number}`, name: title, metacritic: null, genres: [], stores: [], ...rawg[title] } });
    }
    const found = titles.indexOf(url.searchParams.get("search") ?? "") + 1;
    return route.fulfill({ json: { results: found ? [{ id: found, name: titles[found - 1] }] : [] } });
  });
  await page.addInitScript(({ steam, website, openCritic }) => {
    if (openCritic) localStorage.setItem("oc_enabled", "1");
    const asked: string[] = [];
    const key = (set: boolean) => ({ set, hint: null, source: set ? "store" : null });
    const priceOf = (appid: number) => {
      if (!steam) throw "error sending request";
      return steam.prices?.[appid] ?? steam.price ?? 0;
    };
    const commands: Record<string, (args: any) => unknown> = {
      secrets_status: () => ({ rawg: key(true), steam: key(false), opencritic: key(Boolean(openCritic)) }),
      secrets_read: () => "made-up-key",
      sessions_supported_cmd: () => false,
      get_steam_price_try: ({ appid, region }) => {
        asked.push(`${appid} ${region}`);
        return { price: priceOf(appid), currency: steam!.currency };
      },
      steam_get_price: ({ appid }) => {
        const cents = Math.round(priceOf(appid) * 100);
        return { appid, currency: steam!.currency, initial: cents, final_: cents, discount_percent: 0 };
      },
      hltb_search: ({ title }) => {
        asked.push(title);
        return { main_median_hours: website, source: "hltb" };
      },
      get_opencritic_score: ({ title }) => openCritic?.[title] ?? null,
    };
    Object.assign(window, {
      __asked: asked,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: unknown) => {
          if (command in commands) return commands[command](args);
          if (command.startsWith("plugin:")) return null;
          throw `${command} is not mocked`;
        },
      },
    });
  }, { steam, website, openCritic });
  await openEmptyApp(page);
  await putRows(page, rows);
}

const asked = (page: Page) => page.evaluate(() => (window as unknown as { __asked: string[] }).__asked);

const amounts = (initial: number, final: number, days: number, currency = "USD") => ({
  currency, initial, final, discountPercent: Math.round(100 - (final / initial) * 100), lastFetchedISO: at(-days),
});

type Game = { title: string; appid?: number; status?: string; price?: number; currencyCode?: string; saved?: object };

/** The games as an import leaves them. The id of a game is its title. */
const library = (games: Game[]): Rows => ({
  identities: games.map(({ title, appid, saved }) => ({ id: title, title, platform: "PC", ...(appid ? { appid } : {}), ...saved })),
  library: games.map(({ title, status = "Owned", price, currencyCode }) => ({
    id: title, identityId: title, memberId: "everyone", status, ...(price == null ? {} : { price, currencyCode }),
  })),
});

/** Looks every game up the way an import does. */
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
  Object.fromEntries((await dumpStores(page)).library.map((row) => [row.id, row.price == null ? null : `${row.price} ${row.currencyCode}`]));

const card = (page: Page, title: string) =>
  page.getByRole("article").filter({ has: page.getByRole("button", { name: title, exact: true }) });
/** What a cover says: the hours or else the status, and the score. */
const facts = (page: Page, title: string) => card(page, title).locator("p > span");
/** Platform, status, price, hours to beat, price per hour, both scores and the day in the list, which holds what a cover doesn't say. */
const listed = (page: Page, title: string) =>
  page.getByRole("row").filter({ has: page.getByRole("button", { name: title, exact: true }) }).locator("td:not(.library-table__edit)");
const show = (page: Page, view: "Covers" | "List") => page.getByRole("button", { name: view, exact: true }).click();

/** Opens the details of a game in the library. */
async function openDetails(page: Page, title: string) {
  await card(page, title).getByRole("button", { name: title, exact: true }).click();
  await expect(page.getByRole("complementary", { name: `${title} details` }).getByRole("combobox", { name: "Status" })).toBeVisible();
}
const detail = (page: Page, label: string) =>
  page.getByRole("main").locator("dl > div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");
/** The one critic score of the details, with its source: a saved one, or else RAWG's own. */
const critic = (page: Page) => page.getByRole("main").locator("dl > div").filter({ hasText: /^(Metacritic|OpenCritic|RAWG)/ });
/** RAWG's description comes with its score. */
const rawgAnswered = (page: Page) => expect(page.getByRole("link", { name: "Open on RAWG" })).toBeVisible({ timeout: 15_000 });
async function removeSavedScore(page: Page, id: string) {
  await page.evaluate(async (id) => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    const none = { ocScore: undefined, mcScore: undefined, criticScoreSource: undefined };
    await db.identities.update(id, none);
    await db.library.update(id, none);
  }, id);
}

for (const { region, currency, asks, answer, shown, perHour } of [
  { region: "us", currency: "USD", asks: "us", answer: 20, shown: "$20", perHour: "$2" },
  { region: "eu", currency: "EUR", asks: "fr", answer: 19.5, shown: "€19.50", perHour: "€1.95" },
]) {
  const ended = { ...amounts(2000, 400, 2, currency), saleEndISO: at(-1) };
  const older = { ...amounts(2000, 400, 4, currency), saleEndISO: at(-1) };
  const games = [
    { title: "Zzyx Two days", appid: 1 },
    { title: "Zzyx Four days", appid: 2 },
    { title: "Zzyx Wished two days", appid: 3 },
    { title: "Zzyx Wished four days", appid: 4 },
    { title: "Zzyx Old price", appid: 5 },
    { title: "Zzyx Old sale", appid: 6 },
  ];
  const rows: Rows = {
    settings: [{ key: "steam.region", value: region }, { key: "steamPrices.inCents", value: true }],
    ...library(games),
    steamPrices: [
      { appid: 1, ...ended },
      { appid: 2, ...older },
      { appid: 3, ...ended, saleEndISO: undefined },
      { appid: 4, ...older, saleEndISO: undefined },
      { appid: 5, ...amounts(2000, 2000, 45, currency) },
      { appid: 6, ...amounts(2000, 400, 45, currency) },
    ],
    wishlists: [[3, ended], [4, older]].map(([appid, sale]) => ({
      id: appid, appid, title: `Wish ${appid}`, source: "user", platform: null, notes: null, priority: null, addedAtISO: at(-90), ...(sale as object),
    })),
  };

  test(`an ended sale or an old price is not what you paid, Steam answers in ${currency}`, async ({ page }) => {
    await openApp(page, { steam: { currency, price: answer }, website: 10 }, rows);
    await lookUpAll(page);
    expect(await paid(page)).toEqual(Object.fromEntries(games.map(({ title }) => [title, `${answer} ${currency}`])));
    const steamAsked = (await asked(page)).filter((what) => what.endsWith(` ${asks}`));
    expect(steamAsked.sort()).toEqual(games.map(({ appid }) => `${appid} ${asks}`));
    await page.goto("/");
    await show(page, "List");
    for (const { title } of games) await expect(listed(page, title)).toHaveText(["PC", "Owned", shown, "10", perHour, "", "", ""]);
  });

  test(`an ended sale or an old price is not what you paid, Steam is not reached, ${currency}`, async ({ page }) => {
    test.slow();
    await openApp(page, { website: 10 }, rows);
    await lookUpAll(page);
    expect(await paid(page)).toEqual(Object.fromEntries(games.map(({ title }) => [title, null])));
    expect((await dumpStores(page)).steamPrices).toHaveLength(games.length);
    await page.goto("/");
    for (const { title } of games) await expect(facts(page, title)).toHaveText(["10 h to beat"]);
    await show(page, "List");
    for (const { title } of games) await expect(listed(page, title)).toHaveText(["PC", "Owned", "", "10", "", "", "", ""]);
  });
}

test("a wished game gets no paid price, and every other game without one is filled", async ({ page }) => {
  const games = [
    { title: "Zzyx Wished", appid: 1, status: "Wishlist" },
    { title: "Zzyx Wished with a saved price", appid: 2, status: "Wishlist" },
    { title: "Zzyx Saved", appid: 3 },
    { title: "Zzyx Running sale", appid: 4, status: "Backlog" },
    { title: "Zzyx Sale without an end", appid: 5, status: "Playing" },
    { title: "Zzyx No saved price", appid: 6, status: "Beaten" },
    { title: "Zzyx Paid", appid: 7, price: 12.5, currencyCode: "EUR" },
    { title: "Zzyx Free", appid: 8, price: 0, currencyCode: "USD" },
  ];
  await openApp(page, { steam: { currency: "USD", price: 30 }, website: 10 }, {
    ...library(games),
    steamPrices: [
      { appid: 2, ...amounts(2000, 2000, 1) },
      { appid: 3, ...amounts(2000, 2000, 2) },
      { appid: 4, ...amounts(2000, 800, 1), saleEndISO: at(1) },
      { appid: 5, ...amounts(2000, 400, 1) },
    ],
  });
  await lookUpAll(page);
  const after = {
    "Zzyx Wished": null,
    "Zzyx Wished with a saved price": null,
    "Zzyx Saved": "20 USD",
    "Zzyx Running sale": "8 USD",
    "Zzyx Sale without an end": "4 USD",
    "Zzyx No saved price": "30 USD",
    "Zzyx Paid": "12.5 EUR",
    "Zzyx Free": "0 USD",
  };
  expect(await paid(page)).toEqual(after);
  expect((await asked(page)).filter((what) => what.endsWith(" us")).sort()).toEqual(["1 us", "6 us", "7 us", "8 us"]);

  await page.goto("/settings#sources");
  await page.getByRole("button", { name: "Update Steam prices" }).click();
  await expect(page.getByText("Finished. Updated prices for 8 games.")).toBeVisible();
  expect(await paid(page)).toEqual(after);

  await page.goto("/");
  await expect(facts(page, "Zzyx Wished")).toHaveText(["Wishlist"]);
  await show(page, "List");
  await expect(listed(page, "Zzyx Wished")).toHaveText(["PC", "Wishlist", "", "10", "", "", "", ""]);
  await show(page, "Covers");
  await openDetails(page, "Zzyx Wished");
  await expect(detail(page, "Price now")).toHaveText("$30");
  await expect(detail(page, "You paid")).toHaveCount(0);
});

test("a saved price whose sale ends while an import is reviewed is not used", async ({ page }) => {
  await openApp(page, { steam: { currency: "USD", price: 20 }, website: 10 }, {
    ...library([{ title: "Zzyx Ending", appid: 1 }]),
    steamPrices: [{ appid: 1, ...amounts(2000, 400, 1), saleEndISO: at(1) }],
  });
  await page.getByRole("button", { name: /^(Choose a file|Import)$/ }).first().click();
  await page.locator('input[type="file"][accept=".csv,.json"]').setInputFiles({
    name: "games.csv", mimeType: "text/csv", buffer: Buffer.from("Title,Status\nZzyx Other,Backlog"),
  });
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Import rows", exact: true })).toBeVisible();
  const finished = lookUpAll(page);
  await page.waitForTimeout(1500);
  expect(await paid(page)).toEqual({ "Zzyx Ending": null });
  await putRows(page, { steamPrices: [{ appid: 1, ...amounts(2000, 400, 1), saleEndISO: at(0) }] });
  await dialog.getByRole("button", { name: "Back", exact: true }).click();
  await finished;
  expect(await paid(page)).toEqual({ "Zzyx Ending": "20 USD" });
});

const hours = async (page: Page) =>
  Object.fromEntries((await dumpStores(page)).identities.map((row) => [row.title, [row.ttbMedianMainH ?? null, row.ttbSource ?? null]]));
const ZEROS = ["1869", "banana", "blackout"];
const zeroGames = library([...ZEROS, "Goodnight"].map((title) => ({ title })));

for (const website of [7.5, 0, null]) {
  test(`a 0 in the list of play times is no play time, the website answers ${website}`, async ({ page }) => {
    await openApp(page, { website }, zeroGames);
    await lookUpAll(page);
    const found = website ? [website, "hltb"] : [null, null];
    expect(await hours(page)).toEqual({
      ...Object.fromEntries(ZEROS.map((title) => [title, found])),
      Goodnight: [0.8, "hltb-local"],
    });
    expect((await asked(page)).sort()).toEqual(ZEROS);
    await page.goto("/");
    for (const title of ZEROS) await expect(facts(page, title)).toHaveText([website ? "7.5 h to beat" : "Owned"]);
    await expect(facts(page, "Goodnight")).toHaveText(["0.8 h to beat"]);
  });
}

test("Update play times saves no 0", async ({ page }) => {
  await openApp(page, {}, zeroGames);
  await page.goto("/settings#sources");
  await page.getByRole("button", { name: "Update play times" }).click();
  await expect(page.getByText("Finished. Updated play times for 1 game.")).toBeVisible();
  expect(await hours(page)).toEqual({
    ...Object.fromEntries(ZEROS.map((title) => [title, [null, null]])),
    Goodnight: [0.8, "hltb-local"],
  });
});

test("no title of the list has 0 hours", async ({ page, request }) => {
  const shipped = await request.get("/hookdata/hltb.index.json");
  test.skip(!shipped.headers()["content-type"]?.includes("json"), "this build ships without the data files");
  await page.goto("/");
  const { titles, known, wrong } = await page.evaluate(async () => {
    const { lookupLocalHLTB } = await import(/* @vite-ignore */ "/src/data/localDatasets.ts" as string);
    const index = await (await fetch("/hookdata/hltb.index.json")).json();
    const titles = Object.keys(index.titles);
    const wrong: string[] = [];
    let known = 0;
    for (const title of titles) {
      for (const platform of [undefined, "PC", "PlayStation", "Mobile"]) {
        const hours = await lookupLocalHLTB(title, platform);
        if (hours !== null && !(hours > 0)) wrong.push(`${title} on ${platform}: ${hours}`);
        if (hours !== null && !platform) known++;
      }
    }
    return { titles: titles.length, known, wrong };
  });
  expect(wrong).toEqual([]);
  expect(titles).toBeGreaterThan(1000);
  expect(known).toBeGreaterThan(titles * 0.99);
});

const scores = async (page: Page) =>
  Object.fromEntries((await dumpStores(page)).identities.map((row) => [row.title, [row.mcScore ?? row.ocScore ?? null, row.criticScoreSource ?? null]]));

const RAWG: Record<string, RawgAnswer & { score: number | null; wrong: number | null }> = {
  "Zzyx Four": { rating: 4.21, rating_top: 4, score: 84, wrong: 105 },
  "Zzyx Three": { rating: 3.25, rating_top: 3, score: 65, wrong: 108 },
  "Zzyx Five": { rating: 4.47, rating_top: 5, score: 89, wrong: 89 },
  "Zzyx Metacritic": { rating: 3, rating_top: 3, metacritic: 74, score: 74, wrong: 74 },
  "Zzyx Unrated": { rating: 0, rating_top: 0, score: null, wrong: null },
};
const rawgGames = library(Object.keys(RAWG).map((title) => ({ title })));

for (const from of ["asked now", "saved by an older version"]) {
  test(`RAWG's rating counts out of 5, ${from}`, async ({ page }) => {
    test.slow();
    const saved = Object.entries(RAWG).map(([title, { rating, rating_top, metacritic = null, wrong }], n) => ({
      id: n + 1, slug: `r${n + 1}`, title, titleKey: title.toLowerCase(), genres: [], stores: [], screenshots: [], movies: [],
      metacriticScore: metacritic, rating, ratingTop: rating_top, aggregatedScore: wrong,
      updatedAtISO: at(0), mediaUpdatedAtISO: at(0),
    }));
    const old = from !== "asked now";
    await openApp(page, { rawg: old ? {} : RAWG }, { ...rawgGames, ...(old ? { rawgGames: saved } : {}) });
    // The details of a game that wasn't looked up show RAWG's own score too.
    await page.goto("/");
    await openDetails(page, "Zzyx Four");
    // RAWG is asked at most once a second, and the details ask it four things.
    await expect(critic(page)).toHaveText(["RAWG84"], { timeout: 15_000 });
    await page.goto("/");
    await lookUpAll(page);
    expect(await scores(page)).toEqual(
      Object.fromEntries(Object.entries(RAWG).map(([title, { score }]) => [title, score == null ? [null, null] : [score, "rawg"]])),
    );
    for (const [title, { score }] of Object.entries(RAWG)) {
      await page.goto("/");
      await expect(facts(page, title)).toHaveText(["Owned", ...(score == null ? [] : [`RAWG ${score}`])]);
      await openDetails(page, title);
      await rawgAnswered(page);
      await expect(critic(page).locator("dd")).toHaveText(score == null ? [] : [String(score)]);
      // The details show RAWG's own score only where no score is saved.
      await removeSavedScore(page, title);
      await page.goto("/");
      await openDetails(page, title);
      await rawgAnswered(page);
      await expect(critic(page)).toHaveText(score == null ? [] : [`RAWG${score}`]);
    }
  });
}

test("a score of 0, -1 or 105 is not saved", async ({ page }) => {
  const openCritic = { "Zzyx Zero": 0, "Zzyx Minus": -1, "Zzyx Above": 105, "Zzyx Fine": 72.4, "Zzyx Full": 100 };
  await openApp(page, { openCritic, rawg: { "Zzyx Odd": { rating: 0, rating_top: 0, metacritic: 105 } } },
    library([...Object.keys(openCritic), "Zzyx Odd"].map((title) => ({ title }))));
  await lookUpAll(page);
  expect(await scores(page)).toEqual({
    "Zzyx Zero": [null, null],
    "Zzyx Minus": [null, null],
    "Zzyx Above": [null, null],
    "Zzyx Fine": [72, "opencritic"],
    "Zzyx Full": [100, "opencritic"],
    "Zzyx Odd": [null, null],
  });
  await page.goto("/");
  await expect(facts(page, "Zzyx Zero")).toHaveText(["Owned"]);
  await expect(facts(page, "Zzyx Above")).toHaveText(["Owned"]);
});

test("values that look-ups saved earlier stay", async ({ page }) => {
  await openApp(page, { website: 7.5, openCritic: { banana: 80 }, steam: { currency: "USD", price: 20 } }, library([
    { title: "banana", appid: 1, price: 4, currencyCode: "USD", saved: { ttbMedianMainH: 0, ttbSource: "hltb-local", ocScore: 105, criticScoreSource: "rawg" } },
  ]));
  await lookUpAll(page);
  expect(await paid(page)).toEqual({ banana: "4 USD" });
  expect(await hours(page)).toEqual({ banana: [0, "hltb-local"] });
  expect(await scores(page)).toEqual({ banana: [105, "rawg"] });
});
