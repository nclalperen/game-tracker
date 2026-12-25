import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { comparable, dumpStores, useDownloads } from "./data-helpers";
import { openEmptyApp, putRows, type Rows } from "./suggestions-library";

type RawgGame = { playtime?: number; rating?: number; metacritic?: number | null };
type Answers = {
  /** OpenCritic's score for each title. */
  openCritic?: Record<string, number | null>;
  /** What RAWG has for each title. */
  rawg?: Record<string, RawgGame>;
};

/** Stands in for the desktop side and RAWG, and opens the app. No real service is asked. */
async function openApp(page: Page, { openCritic = {}, rawg = {} }: Answers, rows: Rows) {
  const titles = Object.keys(rawg);
  const answer = (title: string) => ({
    id: titles.indexOf(title) + 1, slug: `r${titles.indexOf(title) + 1}`, name: title, genres: [], stores: [], platforms: [], ...rawg[title],
  });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  await page.route("https://api.rawg.io/**", (route) => {
    const url = new URL(route.request().url());
    const number = Number(url.pathname.match(/\/games\/(\d+)$/)?.[1] ?? 0);
    if (number) return route.fulfill({ json: answer(titles[number - 1]) });
    const search = url.searchParams.get("search");
    const media = /\/games\/\d+\//.test(url.pathname);
    const results = media ? [] : titles.filter((title) => !search || title === search).map(answer);
    return route.fulfill({ json: { results } });
  });
  await page.addInitScript((openCritic) => {
    localStorage.setItem("oc_enabled", "1");
    // A cover saves RAWG's answer without its play time, and the details would then not ask again.
    localStorage.setItem("covers_enabled", "0");
    const key = (set: boolean) => ({ set, hint: null, source: set ? "store" : null });
    const commands: Record<string, (args: any) => unknown> = {
      secrets_status: () => ({ rawg: key(true), steam: key(false), opencritic: key(true) }),
      secrets_read: () => "made-up-key",
      sessions_supported_cmd: () => false,
      // `__says` is what both sources answer in the edit window.
      hltb_search: () => ({ main_median_hours: (window as any).__says ?? null, source: "hltb" }),
      get_opencritic_score: ({ title }) => (title in openCritic ? openCritic[title] : ((window as any).__says ?? null)),
    };
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: unknown) => {
          if (command in commands) return commands[command](args);
          if (command.startsWith("plugin:")) return null;
          throw `${command} is not mocked`;
        },
      },
    });
  }, openCritic);
  await openEmptyApp(page);
  await putRows(page, rows);
}

type Values = { ocScore?: number; ttbMedianMainH?: number };
/** Games with their id as title, and the values on the game and its entry. */
const library = (games: Record<string, Values>): Rows => ({
  identities: Object.entries(games).map(([title, values]) => ({
    id: title, title, platform: "PC", ...values,
    ...(values.ocScore == null ? {} : { criticScoreSource: "opencritic" }),
    ...(values.ttbMedianMainH == null ? {} : { ttbSource: "manual" }),
  })),
  library: Object.entries(games).map(([title, values]) => ({ id: title, identityId: title, memberId: "everyone", status: "Backlog", ...values })),
});

/** A field as it is saved on the game and on its entry. */
async function saved(page: Page, field: "ocScore" | "ttbMedianMainH"): Promise<Record<string, unknown[]>> {
  const { identities, library } = await dumpStores(page);
  return Object.fromEntries(library.map((entry) => {
    const game = identities.find(({ id }) => id === entry.identityId)!;
    return [game.title, [game[field] ?? null, entry[field] ?? null]];
  }));
}

const card = (page: Page, title: string) =>
  page.getByRole("article").filter({ has: page.getByRole("button", { name: title, exact: true }) });
/** What a cover says: the hours or else the status, and the score. */
const facts = (page: Page, title: string) => card(page, title).locator("p > span");
const show = (page: Page, view: "Covers" | "List") => page.getByRole("button", { name: view, exact: true }).click();

test("Update critic scores saves only 1 to 100", async ({ page }) => {
  const answers = [0, -1, 0.4, 0.5, 72.4, 100, 100.5, 105, null].map((says, n) => ({ says, score: { 3: 1, 4: 72, 5: 100 }[n] ?? null, n }));
  const games = answers.flatMap(({ says, score, n }) => [
    { title: `Zzyx New ${n}`, says, before: null, after: score },
    { title: `Zzyx Scored ${n}`, says, before: 70, after: score ?? 70 },
  ]);
  await openApp(page, { openCritic: Object.fromEntries(games.map(({ title, says }) => [title, says])) },
    library(Object.fromEntries(games.map(({ title, before }) => [title, before == null ? {} : { ocScore: before }]))));
  await page.goto("/settings#sources");
  await page.getByRole("button", { name: "Update critic scores" }).click();
  await expect(page.getByText("Finished. Updated critic scores for 6 games. Nothing needed updating for 12 games.", { exact: true })).toBeVisible();
  expect(await saved(page, "ocScore")).toEqual(Object.fromEntries(games.map(({ title, after }) => [title, [after, after]])));
  // Only the cards on screen exist.
  await page.setViewportSize({ width: 1280, height: 6000 });
  await page.goto("/");
  for (const { title, after } of games) {
    await expect(facts(page, title)).toHaveText(["Backlog", ...(after == null ? [] : [`OpenCritic ${after}`])]);
  }
});

const SCORE = { button: "OpenCritic score", label: "OpenCritic score", field: "ocScore", nothing: "OpenCritic has no score for this game." } as const;
const HOURS = { button: "HowLongToBeat hours", label: "Hours to beat", field: "ttbMedianMainH", nothing: "HowLongToBeat has no time for this game." } as const;
const input = (dialog: Locator, label: string) => dialog.getByLabel(label, { exact: true });

async function openEditor(page: Page, values: Values = {}) {
  await openApp(page, {}, library({ "Zzyx Edit": values }));
  await page.goto("/");
  await show(page, "List");
  await page.getByRole("button", { name: "Edit Zzyx Edit" }).click();
  return page.getByRole("dialog");
}
async function lookUp(page: Page, name: string, says: number) {
  await page.evaluate((says) => Object.assign(window, { __says: says }), says);
  await page.getByRole("dialog").getByRole("button", { name, exact: true }).click();
}
async function save(dialog: Locator) {
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
}

for (const { source, wrong, good, found, own } of [
  { source: SCORE, wrong: [0, -1, 105], good: 72.4, found: 72, own: 80 },
  { source: HOURS, wrong: [0, -1], good: 7.5, found: 7.5, own: 33 },
]) {
  for (const [kind, before] of [["empty", null], ["filled", own]] as const) {
    test(`${wrong.join(", ")} from the button "${source.button}" leave the ${kind} field as it was`, async ({ page }) => {
      const dialog = await openEditor(page, before == null ? {} : { [source.field]: before });
      const field = input(dialog, source.label);
      const offer = dialog.getByRole("button", { name: /^Use it/ });
      const answerWell = async () => {
        await lookUp(page, source.button, good);
        // An empty field takes a good answer, a filled one offers it.
        if (before == null) await expect(field).toHaveValue(String(found));
        else await expect(offer).toBeVisible();
      };
      for (const says of wrong) {
        // The sentence from before must be gone, or it would prove nothing.
        await answerWell();
        if (before == null) await field.fill("");
        await lookUp(page, source.button, says);
        await expect(dialog.getByRole("status")).toHaveText([source.nothing]);
        await expect(field).toHaveValue(before == null ? "" : String(before));
        await expect(offer).toHaveCount(0);
        await expect(dialog).not.toContainText(" says ");
      }
      await save(dialog);
      expect(await saved(page, source.field)).toEqual({ "Zzyx Edit": [before, before] });
    });
  }
}

test("a typed score is saved from 0 to 100 as it is, and no other", async ({ page }) => {
  const dialog = await openEditor(page);
  const field = input(dialog, SCORE.label);
  for (const typed of ["-5", "101"]) {
    await field.fill(typed);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    expect(await field.evaluate((element: HTMLInputElement) => element.validity.valid)).toBe(false);
    await expect(dialog).toBeVisible();
    expect(await saved(page, "ocScore")).toEqual({ "Zzyx Edit": [null, null] });
  }
  for (const typed of [0, 3.7]) {
    if (!(await dialog.isVisible())) {
      await show(page, "List");
      await page.getByRole("button", { name: "Edit Zzyx Edit" }).click();
    }
    await field.fill(String(typed));
    await save(dialog);
    expect(await saved(page, "ocScore")).toEqual({ "Zzyx Edit": [typed, typed] });
    await show(page, "Covers");
    await expect(facts(page, "Zzyx Edit")).toHaveText(["Backlog", `OpenCritic ${typed}`]);
  }
});

const RAWG: Record<string, { game: Required<RawgGame>; mc: string | null; score: string | null; hours: string | null }> = {
  "Zzyx Zero": { game: { metacritic: 0, rating: 4.2, playtime: 0 }, mc: null, score: "84", hours: null },
  "Zzyx Minus": { game: { metacritic: -1, rating: 4.2, playtime: -1 }, mc: null, score: "84", hours: null },
  "Zzyx Above": { game: { metacritic: 105, rating: 4.2, playtime: 6 }, mc: null, score: "84", hours: "6 h" },
  "Zzyx Fine": { game: { metacritic: 74, rating: 4.2, playtime: 6 }, mc: "MC 74", score: "74", hours: "6 h" },
  "Zzyx Unrated": { game: { metacritic: 105, rating: 0, playtime: 0 }, mc: null, score: null, hours: null },
};
const TITLES = Object.keys(RAWG);
const details = (page: Page, title: string) => page.getByRole("complementary", { name: `${title} details` });
/** The one critic score of the details, with its source. */
const critic = (page: Page, title: string) => details(page, title).locator("dl > div").filter({ hasText: /^(Metacritic|OpenCritic|RAWG)/ });

for (const from of ["asked now", "saved before"] as const) {
  const rawg = from === "asked now" ? Object.fromEntries(TITLES.map((title) => [title, RAWG[title].game])) : {};
  const now = () => new Date().toISOString();

  test(`the details show only possible scores and play times of RAWG, ${from}`, async ({ page }) => {
    test.slow();
    const rows = TITLES.map((title, n) => ({
      id: n + 1, slug: `r${n + 1}`, title, titleKey: title.toLowerCase(), genres: [], stores: [], screenshots: [], movies: [],
      metacriticScore: RAWG[title].game.metacritic, rating: RAWG[title].game.rating, playtimeHours: RAWG[title].game.playtime,
      updatedAtISO: now(), mediaUpdatedAtISO: now(),
    }));
    await openApp(page, { rawg }, { ...library(Object.fromEntries(TITLES.map((title) => [title, {}]))), ...(from === "saved before" ? { rawgGames: rows } : {}) });
    // Asking takes 8 seconds a game, so the unrated one is left to the saved answers.
    for (const title of TITLES.filter((title) => from === "saved before" || title !== "Zzyx Unrated")) {
      const { score, hours } = RAWG[title];
      await page.goto("/");
      await card(page, title).getByRole("button", { name: title, exact: true }).click();
      // RAWG is asked at most once a second, and the details ask it four things. The link is there once it has answered.
      await expect(page.getByRole("link", { name: "Open on RAWG" })).toBeVisible({ timeout: 15_000 });
      await expect(critic(page, title)).toHaveText(score == null ? [] : [`RAWG${score}`]);
      await expect(details(page, title).getByText(/ to beat$/)).toHaveText(hours == null ? [] : [`${hours} to beat`]);
      await expect(details(page, title).getByText("From RAWG", { exact: true })).toHaveCount(hours == null ? 0 : 1);
    }
    expect(await saved(page, "ttbMedianMainH")).toEqual(Object.fromEntries(TITLES.map((title) => [title, [null, null]])));
  });

  test(`Explore shows only possible Metacritic scores, ${from}`, async ({ page }) => {
    const items = TITLES.map((title, n) => ({
      id: n + 1, slug: `r${n + 1}`, title, genres: [], platforms: [], stores: [], metacritic: RAWG[title].game.metacritic,
    }));
    await openApp(page, { rawg }, from === "saved before" ? { rawgLists: [{ key: "trending:1", page: 1, items, fetchedAtISO: now() }] } : { rawgLists: [] });
    await page.goto("/explore");
    for (const title of TITLES) {
      const game = page.getByRole("article").filter({ has: page.getByText(title, { exact: true }) });
      await expect(game).toBeVisible();
      await expect(game.getByText(/^MC/)).toHaveText(RAWG[title].mc ? [RAWG[title].mc] : []);
    }
  });
}

/** The cells of a file, and what is saved. */
const CELLS: Array<[score: string, hours: string, score: number | null, hours: number | null]> = [
  ["101", "0", null, 0],
  ["1000", "12h", null, 12],
  ["0", "11:30", 0, 11.5],
  ["61", "20", 61, 20],
  ["8.5", "", 8.5, null],
  ["85%", "", 85, null],
];
const FILE = ["Title,Status,Platform,OpenCritic score,TTB", ...CELLS.map(([score, hours], n) => `Zzyx File ${n},Backlog,PC,${score},${hours}`)].join("\n");

for (const known of [false, true]) {
  test(`a file's score above 100 is named and not saved, ${known ? `with "Use the file's values" over 80` : "for new games"}`, async ({ page }) => {
    // The browser version looks nothing up, so only the file counts.
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    await openEmptyApp(page);
    const before = { ocScore: 80, ttbMedianMainH: 33 };
    if (known) await putRows(page, library(Object.fromEntries(CELLS.map((_, n) => [`Zzyx File ${n}`, before]))));
    await page.goto("/");
    await page.getByRole("button", { name: /^(Choose a file|Import)$/ }).first().click();
    await page.locator('input[type="file"][accept=".csv,.json"]').setInputFiles({ name: "games.csv", mimeType: "text/csv", buffer: Buffer.from(FILE) });
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(dialog.getByText(/^OpenCritic score above 100/)).toHaveText(
      `OpenCritic score above 100 ("101" and "1000"): 2 rows, so the file's scores are left out.`,
    );
    await expect(dialog.getByText("not understood")).toHaveCount(0);
    if (known) await dialog.getByLabel("Use the file's values for games I already have").check();
    await dialog.getByRole("button", { name: "Import rows", exact: true }).click();
    await expect(page.getByText("ready for enrichment")).toBeVisible();

    const { identities, library: entries } = await dumpStores(page);
    const shown = Object.fromEntries(entries.map((entry) => {
      const game = identities.find(({ id }) => id === entry.identityId)!;
      return [game.title, [game.ocScore ?? entry.ocScore ?? null, game.ttbMedianMainH ?? entry.ttbMedianMainH ?? null]];
    }));
    const after = CELLS.map(([, , score, hours]) => (known ? [score ?? 80, hours ?? 33] : [score, hours]));
    expect(shown).toEqual(Object.fromEntries(after.map((values, n) => [`Zzyx File ${n}`, values])));
    await page.goto("/");
    for (const [n, [score, hours]] of after.entries()) {
      await expect(facts(page, `Zzyx File ${n}`)).toHaveText(
        [hours == null ? "Backlog" : `${hours} h to beat`, ...(score == null ? [] : [`OpenCritic ${score}`])],
      );
    }
  });
}

for (const { scores, line } of [
  { scores: ["101"], line: `OpenCritic score above 100 ("101"): 1 row, so the file's score is left out.` },
  { scores: ["101", "80", "101"], line: `OpenCritic score above 100 ("101"): 2 rows, so the file's scores are left out.` },
  { scores: ["300", "101", "200"], line: `OpenCritic score above 100 ("300", "101" and "200"): 3 rows, so the file's scores are left out.` },
  { scores: ["300", "101", "200", "150"], line: `OpenCritic score above 100 ("300", "101", "200" and 1 more): 4 rows, so the file's scores are left out.` },
  { scores: Array.from({ length: 60 }, (_, n) => `${150 + 14 * n}`), line: `OpenCritic score above 100 ("150", "164", "178" and 57 more): 60 rows, so the file's scores are left out.` },
]) {
  test(`scores above 100 are one line, ${scores.length} in the file from ${scores[0]}, beside what is not understood`, async ({ page }) => {
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    await openEmptyApp(page);
    await page.getByRole("button", { name: /^(Choose a file|Import)$/ }).first().click();
    const rows = [...scores.map((score, n) => `Zzyx ${n},PC,5,${score}`), "Zzyx Odd,Toaster,cheap,61"];
    await page.locator('input[type="file"][accept=".csv,.json"]').setInputFiles({
      name: "games.csv", mimeType: "text/csv", buffer: Buffer.from(["Title,Platform,Price,OpenCritic score", ...rows].join("\n")),
    });
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(dialog.getByText(/OpenCritic score/)).toHaveText([line]);
    await expect(dialog.getByText("2 values in the file were not understood:", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("list", { name: "Values not understood" }).getByRole("listitem")).toHaveText([
      'Platform "Toaster": 1 row, taken as PC.',
      'Price "cheap": 1 row, new games get no price.',
    ]);
  });
}

test("a restored backup holds impossible values as they are in its file", async ({ page }) => {
  await useDownloads(page);
  await openEmptyApp(page);
  await page.goto("/settings#keys");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save a backup" }).click();
  const backup = JSON.parse(await readFile(await (await download).path(), "utf8"));
  const rows = library({
    "Zzyx Minus": { ocScore: -1, ttbMedianMainH: 0 },
    "Zzyx Above": { ocScore: 105, ttbMedianMainH: 0 },
    "Zzyx Zero": { ocScore: 0, ttbMedianMainH: 0 },
  });
  Object.assign(backup.tables, rows);
  await page.getByLabel("Backup file").setInputFiles({ name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await page.getByRole("dialog").getByRole("button", { name: /restore$/i }).click();
  await expect(page.getByRole("status").filter({ hasText: "Backup restored" })).toBeVisible();
  const { identities, library: entries } = comparable(await dumpStores(page));
  expect({ identities, library: entries }).toEqual(comparable(rows as never));
  await page.goto("/");
  await expect(facts(page, "Zzyx Above")).toHaveText(["0 h to beat", "OpenCritic 105"]);
  await card(page, "Zzyx Above").getByRole("button", { name: "Zzyx Above", exact: true }).click();
  await expect(details(page, "Zzyx Above").getByText("0 h to beat", { exact: true })).toBeVisible();
});
