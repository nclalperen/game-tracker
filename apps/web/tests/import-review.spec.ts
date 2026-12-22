import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";

const FILE_INPUT = 'input[type="file"][accept=".csv,.json"]';
const link = (appid: number) => `https://store.steampowered.com/app/${appid}`;
const readExample = () => readFile(new URL("../../../csvexample/steamcsvexample.csv", import.meta.url), "utf8");

const giveFile = (page: Page, content: string, name = "games.csv") =>
  page.locator(FILE_INPUT).setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(content) });

/** Opens the wizard with a file, up to "Map columns". */
async function chooseFile(page: Page, content: string, name?: string) {
  await page.goto("/");
  await page.getByRole("button", { name: /^(Choose a file|Import games)$/ }).click();
  await giveFile(page, content, name);
}

const next = (page: Page) => page.getByRole("button", { name: "Continue" }).click();
const back = (page: Page) => page.getByRole("button", { name: "Back", exact: true }).click();
const asTable = (page: Page) => page.getByRole("radio", { name: "A table with columns" });
const asList = (page: Page) => page.getByRole("radio", { name: "A list, one game per line" });
/** The file is read again before the choice changes, so `check()` would look too early. */
async function choose(radio: Locator) {
  await radio.click();
  await expect(radio).toBeChecked();
}
const fileValues = (page: Page) => page.getByLabel("Use the file's values for games I already have");
const listed = (page: Page, name: string) => page.getByRole("list", { name }).getByRole("listitem");
// Each label also holds its options, so find the picker by the caption alone.
const picker = (page: Page, caption: string) =>
  page.locator("label").filter({ has: page.getByText(caption, { exact: true }).and(page.locator("span")) }).locator("select");

async function finish(page: Page) {
  await page.getByRole("button", { name: "Import rows" }).click();
  await expect(page.getByText("ready for enrichment")).toBeVisible();
}

/** Scrolls through the review table from top to bottom and reads every row. */
async function readTable(page: Page): Promise<string[][]> {
  const region = page.getByRole("region", { name: "After the import" });
  await expect(region.locator("tbody tr[data-index]").first()).toBeVisible();
  const rows = new Map<number, string[]>();
  for (let done = false; !done; ) {
    const part = await region.evaluate((element) => ({
      rows: [...element.querySelectorAll<HTMLElement>("tbody tr[data-index]")].map(
        (row) => [Number(row.dataset.index), [...row.children].map((cell) => cell.textContent ?? "")] as const,
      ),
      atEnd: element.scrollTop + element.clientHeight >= element.scrollHeight - 1,
    }));
    for (const [index, cells] of part.rows) rows.set(index, cells);
    done = part.atEnd;
    if (!done) {
      await region.evaluate(async (element) => {
        element.scrollTop += element.clientHeight / 2;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
    }
  }
  expect([...rows.keys()].sort((a, b) => a - b)).toEqual([...rows.keys()].map((_, index) => index));
  return [...rows.values()];
}

/** The library as the review table shows it. */
async function readSaved(page: Page): Promise<string[][]> {
  const { identities, library } = await dumpStores(page);
  const sign: Record<string, string> = { EUR: "€", TRY: "₺" };
  return library.map((row) => {
    const game = identities.find(({ id }) => id === row.identityId)!;
    const price = row.price as number | undefined;
    const amount = price == null ? "-" : Number.isInteger(price) ? String(price) : price.toFixed(2);
    const code = row.currencyCode as string | undefined;
    return [
      String(game.title),
      String(game.platform),
      String(row.status),
      String(row.memberId),
      price == null ? "-" : code ? `${sign[code]}${amount}` : `${amount} (no currency)`,
      row.playtimeForeverMin == null ? "-" : String(Number(((row.playtimeForeverMin as number) / 60).toFixed(2))),
    ];
  });
}

const sorted = (rows: string[][]) => [...rows].sort((a, b) => a.join().localeCompare(b.join()));

test("the example list under a heading with a comma is repaired from the review", async ({ page }) => {
  const example = await readExample();
  await chooseFile(page, `Games, 2025\n${example.trim().replace(/:\s*(?=https?:)/g, ", ")}`);
  await expect(asTable(page)).toBeChecked();
  await expect(picker(page, "Title *")).toHaveValue("Games");
  await next(page);
  await expect(page.getByText("Your file was read as a table with columns.")).toBeVisible();
  await page.getByRole("button", { name: "Read it as a list instead" }).click();

  await expect(asList(page)).toBeChecked();
  await expect(page.getByRole("dialog").getByRole("combobox")).toHaveCount(0);
  await next(page);
  await expect(page.getByText("Your file was read as a list, one game per line.")).toBeVisible();
  const unsure = page.getByRole("group", { name: "These 2 lines have no link." });
  await unsure.getByLabel("Games, 2025").uncheck();
  await expect(page.getByText("734 rows with 734 games detected.")).toBeVisible();
  await expect(listed(page, "Rows without a title")).toHaveCount(0);
  await expect(listed(page, "Values not understood")).toHaveCount(0);
  const shown = await readTable(page);
  expect(shown).toHaveLength(734);
  await finish(page);
  expect(sorted(await readSaved(page))).toEqual(sorted(shown));
  expect(shown.map(([title]) => title)).toContain("Yes, Your Grace");
});

test("plain titles without links can be imported as a list", async ({ page }) => {
  await chooseFile(page, "Hades\nYes, Your Grace\nCeleste");
  await choose(asList(page));
  await next(page);
  expect((await readTable(page)).map(([title]) => title)).toEqual(["Hades", "Yes, Your Grace", "Celeste"]);
  await finish(page);
  expect((await dumpStores(page)).library).toHaveLength(3);
});

test("a table with links in its notes is repaired, and each reading keeps its own choices", async ({ page }) => {
  await chooseFile(page, `Title, Platform, Price, Notes\nHades, Switch, 5, see ${link(1)}\nCeleste, Xbox, 6, Steam: ${link(2)}`);
  await expect(asList(page)).toBeChecked();
  await next(page);
  await page.getByLabel("Title, Platform, Price, Notes").uncheck();
  await page.getByRole("button", { name: "Read it as a table instead" }).click();

  await expect(asTable(page)).toBeChecked();
  await expect(picker(page, "Platform")).toHaveValue("Platform");
  await page.getByLabel("Prices in this file are in").selectOption("TRY");
  await picker(page, "Platform").selectOption("");
  await picker(page, "Tags / Services").selectOption("Notes");
  await choose(asList(page));
  await next(page);
  await expect(page.getByLabel("Title, Platform, Price, Notes")).toBeChecked();
  await back(page);
  await choose(asTable(page));
  await expect(picker(page, "Platform")).toHaveValue("");
  await expect(picker(page, "Tags / Services")).toHaveValue("Notes");
  await expect(page.getByLabel("Prices in this file are in")).toHaveValue("TRY");

  // Another file starts afresh.
  await back(page);
  await giveFile(page, "Title,Platform,Price\nTunic,PC,3\nInside,Xbox,4\n");
  await expect(picker(page, "Platform")).toHaveValue("Platform");
  await expect(page.getByLabel("Prices in this file are in")).not.toHaveValue("TRY");

  await back(page);
  await giveFile(page, `Title, Platform, Price, Notes\nHades, Switch, €5, see ${link(1)}\nCeleste, Xbox, €6, Steam: ${link(2)}`);
  await choose(asTable(page));
  await next(page);
  expect(await readTable(page)).toEqual([
    ["Hades", "Switch", "Backlog", "everyone", "€5", "-"],
    ["Celeste", "Xbox", "Backlog", "everyone", "€6", "-"],
  ]);
});

test("a file with one line stays as it was read, and says why", async ({ page }) => {
  await chooseFile(page, `Hades: ${link(1145360)}`);
  await next(page);
  await page.getByRole("button", { name: "Read it as a table instead" }).click();
  await expect(page.getByText("This file can't be read as a table. It has only one line")).toBeVisible();
  await expect(page.getByText("1 row with 1 game detected.")).toBeVisible();
  await back(page);
  await asTable(page).click();
  await expect(page.getByText("This file can't be read as a table.")).toBeVisible();
  await expect(asList(page)).toBeChecked();
});

test("JSON offers no choice between list and table", async ({ page }) => {
  await chooseFile(page, "Hades\nCeleste");
  await expect(asTable(page)).toBeVisible();
  await back(page);
  await giveFile(page, JSON.stringify([{ title: "Hades" }, { title: "Celeste" }]), "games.json");
  await expect(picker(page, "Title *")).toHaveValue("title");
  await expect(page.getByRole("radio")).toHaveCount(0);
  await next(page);
  await expect(page.getByText("2 rows with 2 games detected.")).toBeVisible();
  await expect(page.getByText(/file was read as|Read it as/)).toHaveCount(0);
});

for (const useFile of [false, true]) {
  test(`the review shows what is saved for a game you have, ${useFile ? "with" : "without"} the file's values`, async ({ page }) => {
    await chooseFile(page, "Title,Status,Price,Currency,Hours played\nHades,Beaten,12,EUR,\n");
    await next(page);
    await finish(page);

    await chooseFile(page, "Title,Platform,Status,Member,Price,Currency,Hours played\nHades,PC,Playing,,9,TRY,90\nTunic,Switch,Owned,Bob,19.99,EUR,1.5\nInside,,,,7,,0\n");
    await next(page);
    if (useFile) await fileValues(page).check();
    const shown = await readTable(page);
    expect(shown).toEqual([
      useFile ? ["Hades", "PC", "Playing", "everyone", "₺9", "90"] : ["Hades", "PC", "Beaten", "everyone", "€12", "90"],
      ["Tunic", "Switch", "Owned", "Bob", "€19.99", "1.5"],
      ["Inside", "PC", "Backlog", "everyone", "7 (no currency)", "0"],
    ]);
    await finish(page);
    expect(sorted(await readSaved(page))).toEqual(sorted(shown));
  });
}

test("the review names rows without a title and values it did not understand", async ({ page }) => {
  await chooseFile(
    page,
    [
      "Title,Platform,Status,Price,Hours played,Link,Notes",
      `A,Wii U,Completed,12€50,15-20,${link(1)},`,
      "B,PC,Completed,-€5,,,",
      "C,PC,Beaten,TRY 5 (EUR 1),,,",
      "D,PC,Beaten,5 Euro,3,,",
      ",,,5,,,no title here",
    ].join("\n"),
  );
  await expect(page.getByText("Not imported: Notes", { exact: true })).toBeVisible();
  await expect(page.getByText("Steam numbers come from the links in: Link")).toBeVisible();
  await page.getByLabel("Prices with no currency of their own are in").selectOption("TRY");
  await next(page);
  await expect(page.getByText("1 row has no game title and will be left out.")).toBeVisible();
  await expect(listed(page, "Rows without a title")).toHaveText(["Price: 5, Notes: no title here"]);
  await expect(listed(page, "Values not understood")).toHaveText([
    'Platform "Wii U": 1 row, taken as PC.',
    'Status "Completed": 2 rows, new games get Backlog.',
    'Price "12€50": 1 row, new games get no price.',
    'Hours played "15-20": 1 row, new games get no hours.',
    'Price "-€5": 1 row, new games get no price.',
    'Price "TRY 5 (EUR 1)": 1 row, new games get no price.',
    'Currency "Euro", as in "5 Euro": 1 price, taken as TRY.',
  ]);
  expect((await readTable(page)).map((row) => row.slice(0, 5))).toEqual([
    ["A", "PC", "Backlog", "everyone", "-"],
    ["B", "PC", "Backlog", "everyone", "-"],
    ["C", "PC", "Beaten", "everyone", "-"],
    ["D", "PC", "Beaten", "everyone", "₺5"],
  ]);
});

test("games from Steam offer no choice, and show their hours", async ({ page }) => {
  await page.addInitScript(() => {
    const commands: Record<string, unknown> = {
      steam_get_owned_games: [{ appid: 1145360, name: "Hades", playtime_forever_min: 90, has_visible_stats: false }],
      steam_get_recently_played: [],
      steam_scan_manifests: [],
    };
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string) => {
          if (command in commands) return commands[command];
          if (command.startsWith("plugin:")) return null;
          throw `${command} is not mocked`;
        },
      },
    });
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const { setSetting } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await setSetting("steam.myId", "76561197960287930");
  });
  await page.goto("/");
  await page.getByRole("button", { name: /^(Choose a file|Import games)$/ }).click();
  await page.getByTitle("Fetch owned games from Steam").click();
  expect(await readTable(page)).toEqual([["Hades", "PC", "Owned", "everyone", "-", "1.5"]]);
  await expect(page.getByText(/file was read as|Read it as/)).toHaveCount(0);
  await back(page);
  await expect(page.getByRole("radio")).toHaveCount(0);
});