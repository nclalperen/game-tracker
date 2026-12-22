import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";

const FILE = [
  "Title,Platform,Status,Store,Price,Currency",
  "Hades,PC,Backlog,Steam,24.50,EUR",
  "Hades,PC,Backlog,Epic,10,EUR",
  "Celeste,Switch,Playing,,19.99,EUR",
  "Tunic,PC,,,,",
].join("\n");

/** Opens the wizard, from the start panel or from a library with games in it. */
async function openWizard(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: /^(Choose a file|Import games)$/ }).click();
}

/** Goes with a file up to the review step. */
async function review(page: Page, content: string) {
  await openWizard(page);
  await page.locator('input[type="file"][accept=".csv,.json"]').setInputFiles({
    name: "games.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(content),
  });
  await page.getByRole("button", { name: "Continue" }).click();
}

async function finish(page: Page) {
  await page.getByRole("button", { name: "Import rows" }).click();
  await expect(page.getByText("ready for enrichment")).toBeVisible();
}

const fileValues = (page: Page) => page.getByLabel("Use the file's values for games I already have");

async function tables(page: Page) {
  const { identities, library } = await dumpStores(page);
  return { identities, library };
}

/** Changes the entry of a game as the editor does. */
const edit = (page: Page, title: string, changes: object) =>
  page.evaluate(
    async ([title, changes]) => {
      const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
      const game = await db.identities.where("title").equals(title).first();
      await db.library.where("identityId").equals(game.id).modify(changes);
    },
    [title, changes] as const,
  );

/** The games as someone reads them: title, status, price, hours played. */
async function readGames(page: Page) {
  const { identities, library } = await tables(page);
  return library
    .map((row) => {
      const game = identities.find((entry) => entry.id === row.identityId);
      return [game?.title, row.status, row.price ?? null, row.currencyCode ?? null, row.playtimeForeverMin ?? null];
    })
    .sort((a, b) => String(a).localeCompare(String(b)));
}

async function mockSteam(page: Page, games: Array<{ appid: number; name: string; minutes: number }>) {
  await page.addInitScript((games) => {
    const commands: Record<string, () => unknown> = {
      steam_get_owned_games: () =>
        games.map(({ appid, name, minutes }) => ({ appid, name, playtime_forever_min: minutes, has_visible_stats: false })),
      steam_get_recently_played: () => [],
      steam_scan_manifests: () => [],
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
  }, games);
}

async function importFromSteam(page: Page, summary: string) {
  await page.evaluate(async () => {
    const { setSetting } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await setSetting("steam.myId", "76561197960287930");
  });
  await openWizard(page);
  await page.getByTitle("Fetch owned games from Steam").click();
  await expect(page.getByText(summary)).toBeVisible();
  await page.getByLabel("Start desktop enrichment after import").uncheck();
  await finish(page);
}

test("importing the same file twice changes nothing, and edits in between stay", async ({ page }) => {
  await review(page, FILE);
  await expect(page.getByText("4 rows with 3 games detected.")).toBeVisible();
  await expect(page.getByText("3 games are new.")).toBeVisible();
  await expect(fileValues(page)).toHaveCount(0);
  await finish(page);
  expect((await tables(page)).library).toHaveLength(4);

  await edit(page, "Celeste", { status: "Beaten", price: 5 });
  const before = await tables(page);

  await review(page, FILE);
  await expect(page.getByText("0 games are new, and you already have 3.")).toBeVisible();
  await finish(page);
  await expect(page.getByText("Nothing new was added. 4 rows are ready for enrichment.")).toBeVisible();
  expect(await tables(page)).toEqual(before);
});

test("the example list twice gives 734 games and 734 entries, unchanged", async ({ page }) => {
  const list = await readFile(new URL("../../../csvexample/steamcsvexample.csv", import.meta.url), "utf8");
  await review(page, list);
  await finish(page);
  const before = await tables(page);
  expect([before.identities.length, before.library.length]).toEqual([734, 734]);
  await review(page, list);
  await expect(page.getByText("0 games are new, and you already have 734.")).toBeVisible();
  await finish(page);
  expect(await tables(page)).toEqual(before);
});

const steamLink = (appid: number) => `https://store.steampowered.com/app/${appid}`;
const HEADER = "Title,Status,Price,Currency,Link";
const PREYS = [`Prey,Beaten,5,EUR,${steamLink(3970)}`, `Prey,Playing,20,EUR,${steamLink(480490)}`];
const TWO_PREYS = [["Prey", "Beaten", 5, "EUR", null], ["Prey", "Playing", 20, "EUR", null]];

test("two games of one title stay two in one file, also with the file's values", async ({ page }) => {
  const file = [HEADER, ...PREYS].join("\n");
  await review(page, file);
  await expect(page.getByText("2 rows with 2 games detected.")).toBeVisible();
  await expect(page.getByText("2 games are new.")).toBeVisible();
  await finish(page);
  expect(await readGames(page)).toEqual(TWO_PREYS);
  const before = await tables(page);

  await review(page, file);
  await fileValues(page).check();
  await finish(page);
  expect(await tables(page)).toEqual(before);
});

test("two games of one title stay two in two files, also with the file's values", async ({ page }) => {
  await review(page, `${HEADER}\n${PREYS[0]}`);
  await finish(page);
  await review(page, `${HEADER}\n${PREYS[1]}`);
  await expect(page.getByText("1 game is new.")).toBeVisible();
  await finish(page);
  expect(await readGames(page)).toEqual(TWO_PREYS);
  await review(page, `${HEADER}\n${PREYS[1]}`);
  await fileValues(page).check();
  await finish(page);
  expect(await readGames(page)).toEqual(TWO_PREYS);
});

test("the review names titles that share a Steam number, and the joined rows", async ({ page }) => {
  const [reach, halo3] = ["Halo: Reach", "Halo 3"].map((title) => `${title},Owned,5,EUR,${steamLink(976730)}`);
  const pair = page.getByText("Halo 3 is taken as Halo: Reach, same Steam number.");
  await review(page, [HEADER, reach, halo3, "Hades,Owned,,,", "HADES™,Owned,,,"].join("\n"));
  await expect(page.getByText("4 rows with 2 games detected.")).toBeVisible();
  await expect(pair).toBeVisible();
  await expect(page.getByRole("list", { name: "Joined rows" }).getByRole("listitem")).toHaveText(["Halo 3", "HADES™"]);
  await finish(page);

  await review(page, `${HEADER}\n${halo3}`);
  await expect(page.getByText("0 games are new, and you already have 1.")).toBeVisible();
  await expect(pair).toBeVisible();
  await expect(page.getByRole("list", { name: "Joined rows" })).toHaveCount(0);
});

test("Steam and a file without members leave another member's entry alone", async ({ page }) => {
  await mockSteam(page, [{ appid: 1145360, name: "Hades", minutes: 600 }]);
  await review(page, "Title,Member,Status,Price,Currency\nHades,Bob,Beaten,1,EUR\nTunic,Bob,Beaten,2,EUR\n");
  await page.getByLabel("Start desktop enrichment after import").uncheck();
  await finish(page);
  const bobs = (await tables(page)).library;

  await importFromSteam(page, "0 games are new, and you already have 1. 1 more entry is added");
  await review(page, "Title,Status,Price,Currency\nTunic,Playing,9,EUR\n");
  await fileValues(page).check();
  await expect(page.getByText("0 games are new, and you already have 1. 1 more entry is added")).toBeVisible();
  await page.getByLabel("Start desktop enrichment after import").uncheck();
  await finish(page);

  const { library } = await tables(page);
  expect(library).toHaveLength(4);
  expect(library.filter((row) => row.memberId === "Bob")).toEqual(bobs);
  expect(await readGames(page)).toEqual([
    ["Hades", "Beaten", 1, "EUR", null],
    ["Hades", "Owned", null, null, 600],
    ["Tunic", "Beaten", 2, "EUR", null],
    ["Tunic", "Playing", 9, "EUR", null],
  ]);
});

test("a deleted game counts as new when it is imported again", async ({ page }) => {
  await review(page, FILE);
  await finish(page);
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    const game = await db.identities.where("title").equals("Celeste").first();
    await db.library.where("identityId").equals(game.id).delete();
  });
  await review(page, FILE);
  await expect(page.getByText("4 rows with 3 games detected.")).toBeVisible();
  await expect(page.getByText("1 game is new, and you already have 2.", { exact: true })).toBeVisible();
  await finish(page);
  await expect(page.getByText("1 row was added. 4 rows are ready for enrichment.")).toBeVisible();
  const { identities, library } = await tables(page);
  expect([identities.length, library.length]).toEqual([3, 4]);
});

test("the file's values are taken only when asked for", async ({ page }) => {
  const link = "https://store.steampowered.com/app/504230";
  await review(page, `Title,Status,Price,Currency,Link\nCeleste,Playing,19.99,EUR,${link}\nTunic,Playing,,,\n`);
  await finish(page);
  await edit(page, "Celeste", { price: undefined, currencyCode: undefined });
  await edit(page, "Tunic", { status: "Beaten" });

  const changed = `Title,Status,Price,Currency,Link\nCeleste (Classic),Beaten,8,USD,${link}\nTunic,,30,EUR,\nInside,Owned,,,\n`;
  await review(page, changed);
  await expect(page.getByText("1 game is new, and you already have 2.")).toBeVisible();
  await expect(fileValues(page)).not.toBeChecked();
  await finish(page);
  expect(await readGames(page)).toEqual([
    ["Celeste", "Playing", 8, "USD", null],
    ["Inside", "Owned", null, null, null],
    ["Tunic", "Beaten", 30, "EUR", null],
  ]);

  await edit(page, "Celeste", { price: 1 });
  await review(page, changed);
  await fileValues(page).check();
  await finish(page);
  expect(await readGames(page)).toEqual([
    ["Celeste (Classic)", "Beaten", 8, "USD", null],
    ["Inside", "Owned", null, null, null],
    // The file has no status for this one, so the edited one stays.
    ["Tunic", "Beaten", 30, "EUR", null],
  ]);
});

test("Steam after a spreadsheet without links gives one entry per game", async ({ page }) => {
  await mockSteam(page, [
    { appid: 1145360, name: "Hades", minutes: 600 },
    { appid: 524220, name: "NieR:Automata™", minutes: 90 },
    { appid: 553420, name: "TUNIC", minutes: 0 },
  ]);
  await review(page, "Title,Member,Status,Price,Currency\nHades,you,Beaten,12.50,EUR\nNier: Automata,you,Playing,20,TRY\n");
  await page.getByLabel("Start desktop enrichment after import").uncheck();
  await finish(page);

  await importFromSteam(page, "1 game is new, and you already have 2.");
  const expected = [
    ["Hades", "Beaten", 12.5, "EUR", 600],
    ["Nier: Automata", "Playing", 20, "TRY", 90],
    ["TUNIC", "Owned", null, null, 0],
  ];
  expect(await readGames(page)).toEqual(expected);

  const before = await tables(page);
  await importFromSteam(page, "0 games are new, and you already have 3.");
  expect(await tables(page)).toEqual(before);
});

for (const source of ["a spreadsheet", "Steam"]) {
  test(`your own Hades from ${source} stays apart from the sample one`, async ({ page }) => {
    await mockSteam(page, [{ appid: 1145360, name: "Hades", minutes: 600 }]);
    await page.goto("/");
    await page.getByRole("button", { name: "Look around with sample games" }).click();
    await expect(page.getByText("You are looking at sample games.")).toBeVisible();

    if (source === "Steam") {
      await importFromSteam(page, "1 game is new.");
    } else {
      await review(page, "Title,Status,Link\nHades,Owned,https://store.steampowered.com/app/1145360\n");
      await expect(page.getByText("1 game is new.")).toBeVisible();
      await page.getByLabel("Start desktop enrichment after import").uncheck();
      await finish(page);
    }
    await page.getByRole("button", { name: "Close", exact: true }).first().click();
    expect((await tables(page)).library).toHaveLength(5);

    await page.getByRole("button", { name: "Remove sample games" }).click();
    await expect(page.getByText("You are looking at sample games.")).toHaveCount(0);
    expect(await readGames(page)).toEqual([["Hades", "Owned", null, null, source === "Steam" ? 600 : null]]);
    expect((await tables(page)).identities).toHaveLength(1);
  });
}
