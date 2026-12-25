import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";
import { openEmptyApp, putRows, type Rows } from "./suggestions-library";

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const WEEK_AGO = at(-7).slice(0, 19);
const TITLE = "Zzyx Quest";

/** RAWG's full answer for a game. `updated` is the day RAWG last changed its own page. */
const full = (id: number, name: string, more: object = {}) => ({
  id, slug: `r${id}`, name, updated: WEEK_AGO,
  description: `<p>About ${name}</p>`, released: "2015-05-18", playtime: 46,
  metacritic: 92, rating: 4.65, rating_top: 5, ratings_count: 6000, screenshots_count: 60,
  background_image: "https://media.rawg.io/a.jpg", background_image_additional: "https://media.rawg.io/b.jpg",
  genres: [{ name: "RPG" }, { name: "Action" }], tags: [{ name: "Open World" }], platforms: [{ platform: { name: "PC" } }],
  stores: [{ id: 1, url: "", store: { id: 5, name: "GOG", domain: "gog.com" } }],
  developers: [{ name: "Studio" }], publishers: [{ name: "House" }], esrb_rating: { name: "Mature" },
  ...more,
});
/** What RAWG sends for a game when it has no values. */
const NOTHING = {
  description: "", released: null, playtime: 0, metacritic: null, rating: 0, rating_top: 0, ratings_count: 0, screenshots_count: 0,
  background_image: null, background_image_additional: null, genres: [], tags: [], platforms: [], stores: [], developers: [], publishers: [],
  esrb_rating: null,
};

type World = {
  /** RAWG's answer for each title it is asked for. */
  games: Record<string, ReturnType<typeof full>>;
  /** Everything RAWG was asked since the last `took`. */
  asked: string[];
  away: boolean;
  /** The pictures RAWG has of every game. */
  pictures: Array<{ id: number; image: string }>;
};

/** Stands in for the desktop side and RAWG, and opens the app. No real service is asked. */
async function openApp(page: Page, games: World["games"], rows: Rows): Promise<World> {
  const world: World = { games, asked: [], away: false, pictures: [{ id: 1, image: "https://media.rawg.io/s.jpg" }] };
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  await page.route("https://api.rawg.io/**", (route) => {
    if (world.away) return route.abort();
    const url = new URL(route.request().url());
    const [, id, media] = url.pathname.match(/\/games\/(\d+)(?:\/(\w+))?$/) ?? [];
    if (media) {
      world.asked.push(media);
      return route.fulfill({ json: { results: media === "screenshots" ? world.pictures : [] } });
    }
    if (id) {
      world.asked.push("game");
      return route.fulfill({ json: Object.values(world.games).find((game) => game.id === Number(id)) });
    }
    world.asked.push("search");
    const found = world.games[url.searchParams.get("search") ?? ""];
    return route.fulfill({ json: { results: found ? [{ id: found.id, name: found.name }] : [] } });
  });
  await page.addInitScript(() => {
    const key = (set: boolean) => ({ set, hint: null, source: set ? "store" : null });
    const commands: Record<string, () => unknown> = {
      secrets_status: () => ({ rawg: key(true), steam: key(false), opencritic: key(false) }),
      secrets_read: () => "made-up-key",
      sessions_supported_cmd: () => false,
      hltb_search: () => ({ main_median_hours: null, source: "hltb" }),
    };
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string) => {
          if (command in commands) return commands[command]();
          if (command.startsWith("plugin:")) return null;
          throw `${command} is not mocked`;
        },
      },
    });
  });
  await openEmptyApp(page);
  // Settings has no covers. The open library could show the new rows and ask RAWG already.
  await page.goto("/settings");
  await putRows(page, rows);
  return world;
}

/** Games without a Steam number, as an import leaves them. The id of a game is its title. */
const library = (...titles: string[]): Rows => ({
  identities: titles.map((title) => ({ id: title, title, platform: "PC" })),
  library: titles.map((title) => ({ id: title, identityId: title, memberId: "everyone", status: "Backlog" })),
});

/** What RAWG was asked since the last call, once it has not been asked for a while. It is asked at most once a second. */
async function took(page: Page, world: World): Promise<string[]> {
  let before = -1;
  while (before !== world.asked.length) {
    before = world.asked.length;
    await page.waitForTimeout(2500);
  }
  return world.asked.splice(0).sort();
}

const covers = (page: Page, on: boolean) =>
  page.evaluate((on) => localStorage.setItem("covers_enabled", on ? "1" : "0"), on);

async function openLibrary(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("article").first()).toBeVisible();
}

async function lookUp(page: Page, ...titles: string[]) {
  await page.goto("/settings");
  await page.evaluate(async (titles) => {
    const { getEnrichmentRunner } = await import(/* @vite-ignore */ "/src/state/enrichmentRunner.ts" as string);
    const runner = getEnrichmentRunner();
    await runner.start(titles.map((title) => ({ id: title, identityId: title, title, appid: null })));
    while (!runner.getSnapshot().finished) await new Promise((done) => setTimeout(done, 100));
  }, titles);
}

const card = (page: Page, title: string) =>
  page.getByRole("article").filter({ has: page.getByRole("button", { name: title, exact: true }) });
const details = (page: Page) => page.getByRole("complementary", { name: `${TITLE} details` });
async function openDetails(page: Page, title: string) {
  await card(page, title).getByRole("button", { name: title, exact: true }).click();
  await expect(details(page).getByRole("heading", { level: 2, name: title, exact: true })).toBeVisible();
}

const length = (page: Page) => details(page).getByRole("heading", { name: / to beat$/ });
const panel = (page: Page) => details(page).getByRole("tabpanel");
/** The description stands above the facts, without a heading of its own. */
const description = (page: Page) => panel(page).locator("div:has(+ dl)");
const about = (page: Page, label: string) =>
  panel(page).locator("dl > div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");
const store = (page: Page, name: RegExp) => panel(page).getByRole("link", { name });

/** The details show all that RAWG said. */
async function expectAll(page: Page, name = TITLE) {
  await expect(length(page)).toHaveText("46 h to beat", { timeout: 15_000 });
  await expect(details(page).getByText("From RAWG", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "About" }).click();
  await expect(description(page)).toHaveText(`About ${name}`);
  await expect(about(page, "Developer")).toHaveText("Studio");
  await expect(about(page, "Released")).toHaveText("2015-05-18");
  await page.getByRole("tab", { name: "Stores" }).click();
  await expect(store(page, /^GOG/)).toHaveAttribute("href", "https://gog.com");
}

const saved = async (page: Page) => (await dumpStores(page)).rawgGames;
const hours = async (page: Page) =>
  Object.fromEntries((await dumpStores(page)).identities.map((row) => [row.title, [row.ttbMedianMainH ?? null, row.ttbSource ?? null]]));

for (const first of ["a cover", "the look-up"]) {
  test(`the details show all that ${first} was told, and the look-up leaves RAWG's hours alone`, async ({ page }) => {
    test.slow();
    const world = await openApp(page, { [TITLE]: full(7, TITLE) }, library(TITLE));
    if (first === "a cover") await openLibrary(page);
    else await lookUp(page, TITLE);
    expect(await took(page, world)).toEqual(["game", "search"]);
    // Once more, now with RAWG's answer saved.
    await lookUp(page, TITLE);
    expect(await took(page, world)).toEqual([]);
    expect(await hours(page)).toEqual({ [TITLE]: [null, null] });
    await openLibrary(page);
    await openDetails(page, TITLE);
    await expectAll(page);
    expect(await took(page, world)).toEqual(["movies", "screenshots"]);
    world.away = true;
    await openLibrary(page);
    await openDetails(page, TITLE);
    await expectAll(page);
    await lookUp(page, TITLE);
    expect(await hours(page)).toEqual({ [TITLE]: [null, null] });
  });
}

test("the look-up saves RAWG's hours after the details were opened", async ({ page }) => {
  test.slow();
  const world = await openApp(page, { [TITLE]: full(7, TITLE) }, library(TITLE));
  await covers(page, false);
  await openLibrary(page);
  await openDetails(page, TITLE);
  await expectAll(page);
  expect(await took(page, world)).toEqual(["game", "movies", "screenshots", "search"]);
  await lookUp(page, TITLE);
  expect(await took(page, world)).toEqual([]);
  expect(await hours(page)).toEqual({ [TITLE]: [46, "rawg"] });
});

const FULL_ROW = {
  id: 7, slug: "r7", title: TITLE, titleKey: "zzyx quest", descriptionRaw: "<p>Before</p>", released: "2014-01-01", playtimeHours: 30,
  metacriticScore: 80, rating: 4, ratingTop: 4, ratingsCount: 100, aggregatedScore: 80, rawgScore: null, screenshotsCount: 10,
  backgroundImage: "https://media.rawg.io/old.jpg", backgroundImageAdditional: "https://media.rawg.io/old2.jpg",
  genres: ["Puzzle"], tags: ["Old"], platforms: ["Mac"], stores: [{ id: 1, name: "Steam", url: "https://store.steampowered.com/app/1", domain: "store.steampowered.com" }],
  developers: ["Before"], publishers: ["Before"], esrb: "Teen", screenshots: [{ id: 3, image: "https://media.rawg.io/old3.jpg" }], movies: [],
};
const NEW_VALUES = {
  id: 7, slug: "r7", title: TITLE, titleKey: "zzyx quest", descriptionRaw: `<p>About ${TITLE}</p>`, released: "2015-05-18", playtimeShown: 46,
  metacriticScore: 92, rating: 4.65, ratingTop: 5, ratingsCount: 6000, aggregatedScore: 92, screenshotsCount: 60,
  backgroundImage: "https://media.rawg.io/a.jpg", backgroundImageAdditional: "https://media.rawg.io/b.jpg",
  genres: ["RPG", "Action"], tags: ["Open World"], platforms: ["PC"], stores: [{ id: 5, name: "GOG", url: null, domain: "gog.com" }],
  developers: ["Studio"], publishers: ["House"], esrb: "Mature", rawgScore: null,
};

for (const by of ["a cover", "the details"]) {
  const old = { updatedAtISO: at(-31), mediaUpdatedAtISO: at(-1) };
  // Only the details write the hours that the look-up saves with the game. A cover leaves them as they were.
  const hoursAfter = (answer: number) => ({ playtimeHours: by === "a cover" ? FULL_ROW.playtimeHours : answer });

  async function ask(page: Page, world: World) {
    if (by === "the details") await covers(page, false);
    await openLibrary(page);
    if (by === "the details") await openDetails(page, TITLE);
    expect(await took(page, world)).toEqual(by === "a cover" ? ["game", "search"] : ["game", "movies", "screenshots", "search"]);
  }
  /** The saved row without its dates. A cover saves the date of RAWG's page, the details that of today. */
  async function savedRow(page: Page) {
    const [{ updatedAtISO, mediaUpdatedAtISO: _media, ...row }, ...more] = await saved(page);
    expect(more).toEqual([]);
    if (by === "a cover") expect(updatedAtISO).toBe(WEEK_AGO);
    else expect(Date.now() - Date.parse(updatedAtISO as string)).toBeLessThan(10 * 60_000);
    return row;
  }

  test(`a row of 31 days takes RAWG's new values, asked by ${by}`, async ({ page }) => {
    test.slow();
    const world = await openApp(page, { [TITLE]: full(7, TITLE) }, { ...library(TITLE), rawgGames: [{ ...FULL_ROW, ...old }] });
    await ask(page, world);
    const { screenshots, ...row } = await savedRow(page);
    expect(row).toEqual({ ...NEW_VALUES, ...hoursAfter(46), movies: [] });
    expect(screenshots).toMatchObject([{ image: by === "a cover" ? "https://media.rawg.io/old3.jpg" : "https://media.rawg.io/s.jpg" }]);
    if (by === "a cover") await openDetails(page, TITLE);
    await expectAll(page);
  });

  test(`an answer without values loses nothing, asked by ${by}`, async ({ page }) => {
    test.slow();
    const world = await openApp(page, { [TITLE]: full(7, TITLE, NOTHING) }, { ...library(TITLE), rawgGames: [{ ...FULL_ROW, ...old }] });
    world.pictures = [];
    await ask(page, world);
    expect(await savedRow(page)).toEqual({
      ...FULL_ROW, ...hoursAfter(0), playtimeShown: 30,
      // The look-up saves the score, so there the newest answer counts.
      metacriticScore: null, rating: 0, ratingTop: 0, ratingsCount: 0, aggregatedScore: null,
    });
    // What is shown is what is saved, also right after the answer.
    if (by === "a cover") await openDetails(page, TITLE);
    await expect(length(page)).toHaveText("30 h to beat");
    await page.getByRole("tab", { name: "About" }).click();
    await expect(description(page)).toHaveText("Before");
    await expect(about(page, "Developer")).toHaveText("Before");
    await expect(about(page, "Publisher")).toHaveText("Before");
    await expect(about(page, "Released")).toHaveText("2014-01-01");
    await page.getByRole("tab", { name: "Stores" }).click();
    await expect(store(page, /^Steam/)).toHaveAttribute("href", "https://store.steampowered.com/app/1");
  });
}

for (const by of ["a cover", "the details"]) {
  test(`a store saved as "gog.com" leads to the store after an answer without stores, asked by ${by}`, async ({ page }) => {
    test.slow();
    const stores = [
      { id: 5, name: "GOG", url: "gog.com" },
      { id: 1, name: "Steam", url: "https://store.steampowered.com/app/1" },
      { id: 11, name: "Epic Games", url: "/nowhere" },
    ];
    const world = await openApp(page, { [TITLE]: full(7, TITLE, { stores: [] }) }, {
      ...library(TITLE), rawgGames: [{ ...FULL_ROW, stores, updatedAtISO: at(-31) }],
    });
    if (by === "the details") await covers(page, false);
    await openLibrary(page);
    if (by === "a cover") expect(await took(page, world)).toEqual(["game", "search"]);
    await openDetails(page, TITLE);
    await took(page, world);
    expect((await saved(page))[0].stores).toEqual([
      { id: 5, name: "GOG", url: null, domain: "gog.com" }, stores[1], { id: 11, name: "Epic Games", url: null, domain: null },
    ]);
    await page.getByRole("tab", { name: "Stores" }).click();
    const links = panel(page).locator("a");
    await expect(links).toHaveCount(3);
    expect(await links.evaluateAll((all) => all.map((link) => link.getAttribute("href")))).toEqual(["https://gog.com", stores[1].url, null]);
  });
}

test("two answers saved at the same moment are joined", async ({ page }) => {
  await openApp(page, {}, library(TITLE));
  await page.evaluate(async () => {
    const { upsertRawgGame } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    const row = { id: 7, slug: "r7", title: "Zzyx", titleKey: "zzyx", updatedAtISO: new Date().toISOString() };
    await Promise.all([
      upsertRawgGame({ ...row, genres: ["RPG"], stores: [], playtimeShown: 46, playtimeHours: 46, metacriticScore: 74 }),
      upsertRawgGame({ ...row, genres: [], stores: [{ id: 5, name: "GOG", url: "https://www.gog.com/game/zz", domain: "gog.com" }], playtimeShown: 0 }),
      upsertRawgGame({ ...row, genres: [], stores: [{ id: 5, name: "GOG", url: null, domain: "gog.com" }], playtimeShown: -1, metacriticScore: null }),
    ]);
  });
  expect(await saved(page)).toMatchObject([{
    genres: ["RPG"], playtimeShown: 46, playtimeHours: 46, metacriticScore: null,
    stores: [{ id: 5, name: "GOG", url: "https://www.gog.com/game/zz", domain: "gog.com" }],
  }]);
});
