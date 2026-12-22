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
      `A,Wii U,Someday,12€50,15-20,${link(1)},`,
      "B,PC,Someday,-€5,,,",
      "C,PC,Beaten,TRY 5 (EUR 1),,,",
      "D,PC,Beaten,5 kr,3,,",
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
    'Status "Someday": 2 rows, new games get Backlog.',
    'Price "12€50": 1 row, new games get no price.',
    'Hours played "15-20": 1 row, new games get no hours.',
    'Price "-€5": 1 row, new games get no price.',
    'Price "TRY 5 (EUR 1)": 1 row, new games get no price.',
    'Currency "kr", as in "5 kr": 1 price, taken as TRY.',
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
const openImport = (page: Page) => page.getByRole("button", { name: /^(Choose a file|Import games)$/ }).click();
const importRows = (page: Page) => page.getByRole("button", { name: "Import rows" });
const libraryChanged = (page: Page) => page.getByRole("alert").filter({ hasText: "Your library changed in the meantime" });

/** Puts games in the library, or changes them, without the app's window knowing. */
async function putGames(page: Page, games: Array<{ id: string; title: string } & Record<string, unknown>>) {
  await page.evaluate(async (rows) => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.identities.bulkPut(rows.map(({ id, title }) => ({ id, title, platform: "PC" })));
    await db.library.bulkPut(rows.map(({ id, title: _title, ...rest }) => ({ id: `entry-${id}`, identityId: id, memberId: "everyone", status: "Owned", ...rest })));
  }, games);
}

test("a copy deleted while the window was closed is gone from the review, and the import writes what it shows", async ({ page }) => {
  await page.goto("/");
  await putGames(page, [
    { id: "a", title: "Doom", price: 1, currencyCode: "EUR" },
    { id: "b", title: "Doom", status: "Playing" },
  ]);
  await chooseFile(page, "Title,Status,Price,Currency\nDoom,Beaten,9,TRY\nFez,Owned,3,EUR");
  await next(page);
  await expect(listed(page, "Rows not imported")).toHaveCount(1);
  expect((await readTable(page)).map(([title]) => title)).toEqual(["Fez"]);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Edit Doom", exact: true }).first().click();
  page.once("dialog", (question) => question.accept());
  await page.getByRole("dialog").getByRole("button", { name: "Delete game" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await openImport(page);
  await expect(page.getByText("1 game is new, and you already have 1.")).toBeVisible();
  await expect(listed(page, "Rows not imported")).toHaveCount(0);
  const shown = await readTable(page);
  expect(shown.map(([title]) => title)).toEqual(["Doom", "Fez"]);
  await finish(page);
  expect(sorted(await readSaved(page))).toEqual(sorted(shown));
});

test("a price changed while the window was closed is the one in the review", async ({ page }) => {
  await page.goto("/");
  await putGames(page, [{ id: "a", title: "Tunic" }]);
  await chooseFile(page, "Title,Status,Price,Currency\nTunic,Beaten,20,EUR");
  await next(page);
  expect(await readTable(page)).toEqual([["Tunic", "PC", "Owned", "everyone", "€20", "-"]]);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Edit Tunic", exact: true }).first().click();
  const editor = page.getByRole("dialog");
  await editor.getByLabel("Price you paid").fill("33");
  await editor.getByLabel("Currency").selectOption("GBP");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await openImport(page);
  expect(await readTable(page)).toEqual([["Tunic", "PC", "Owned", "everyone", "£33", "-"]]);
  await finish(page);
  expect((await dumpStores(page)).library).toMatchObject([{ price: 33, currencyCode: "GBP" }]);
});

test("a library that changes while the review is open is caught before anything is written", async ({ page }) => {
  await page.goto("/");
  await putGames(page, [{ id: "a", title: "Tunic" }, { id: "b", title: "Inside" }]);
  await chooseFile(page, "Title,Status,Price,Currency\nTunic,Beaten,20,EUR\nFez,Owned,3,EUR");
  await next(page);
  expect((await readTable(page))[0]).toEqual(["Tunic", "PC", "Owned", "everyone", "€20", "-"]);

  await putGames(page, [{ id: "a", title: "Tunic", price: 33, currencyCode: "EUR" }]);
  const before = await dumpStores(page);
  await importRows(page).click();
  await expect(libraryChanged(page)).toBeVisible();
  const { identities, library } = await dumpStores(page);
  expect({ identities, library }).toEqual({ identities: before.identities, library: before.library });
  await expect(importRows(page)).toBeFocused();
  const shown = await readTable(page);
  expect(shown).toEqual([
    ["Tunic", "PC", "Owned", "everyone", "€33", "-"],
    ["Fez", "PC", "Owned", "everyone", "€3", "-"],
  ]);

  // Details that the table has no column for don't stop it, such as those a look-up adds. They are kept.
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.identities.update("a", { mcScore: 85 });
  });

  // A change to another game makes no difference to this import.
  await putGames(page, [{ id: "b", title: "Inside", price: 5, currencyCode: "EUR" }]);
  await finish(page);
  expect(sorted((await readSaved(page)).filter(([title]) => title !== "Inside"))).toEqual(sorted(shown));
  expect((await dumpStores(page)).identities.find(({ id }) => id === "a")).toMatchObject({ mcScore: 85 });
});

test("a switch and Continue in the same instant leave the sentence with its own rows", async ({ page }) => {
  await page.goto("/");
  await putGames(page, Array.from({ length: 6000 }, (_, index) => ({ id: `own-${index}`, title: `Own ${index}` })));
  await chooseFile(page, `Title, Platform, Price, Notes\nHades, Switch, €5, see ${link(1)}\nCeleste, Xbox, €6, Steam: ${link(2)}`);
  await expect(asList(page)).toBeChecked();
  await page.evaluate(() => {
    const dialog = document.querySelector("dialog")!;
    dialog.querySelector<HTMLInputElement>("input[type=radio]")!.click();
    [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Continue")!.click();
  });
  await expect(asTable(page)).toBeChecked();
  await expect(picker(page, "Platform")).toHaveValue("Platform");
  await next(page);
  await expect(page.getByText("Your file was read as a table with columns.")).toBeVisible();
  expect((await readTable(page)).map(([title]) => title)).toEqual(["Hades", "Celeste"]);

  // The same from the review: nothing is imported from a reading that is on its way out.
  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("dialog button")];
    buttons.find((button) => button.textContent === "Read it as a list instead")!.click();
    buttons.find((button) => button.textContent === "Import rows")!.click();
  });
  await expect(asList(page)).toBeChecked();
  expect((await dumpStores(page)).library).toHaveLength(6000);
});

for (const scale of [1, 1.25]) {
  test.describe(`on a screen at ${scale * 100}%`, () => {
    test.use({ deviceScaleFactor: scale });

    test("End reaches the last row of the review at once, and the columns keep their place", async ({ page }) => {
      const long = " with a rather long name that would have to go over two lines in the review table";
      const titles = Array.from({ length: 3000 }, (_, index) => `Game ${index}${index % 7 ? "" : long}`);
      await chooseFile(page, `Title,Platform,Status,Price\n${titles.map((title, index) => `${title},${index % 50 ? "PC" : "PlayStation"},${index % 3 ? "Owned" : "Abandoned"},€${index}.25`).join("\n")}`);
      await next(page);
      const region = page.getByRole("region", { name: "After the import" });
      await expect(region.locator("tbody tr[data-index]").first()).toBeVisible();
      await expect(region.getByText(titles[0], { exact: true })).toHaveAttribute("title", titles[0]);
      const places = () =>
        region.locator("th").evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().x));
      const atTop = await places();
      for (const top of [5000, 40_000, 90_000]) {
        await region.evaluate(async (element, scrollTop) => {
          element.scrollTop = scrollTop;
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }, top);
        expect(await places()).toEqual(atTop);
      }
      await region.evaluate((element) => (element.scrollTop = 0));
      await region.focus();
      await page.keyboard.press("End");
      await expect(region.getByText("Game 2999", { exact: true })).toBeInViewport({ ratio: 1 });
      expect(await places()).toEqual(atTop);
      const cut = await region.locator("tr[data-index]").evaluateAll((rows) =>
        rows.flatMap((row) => [...row.children].slice(1)).filter((cell) => cell.scrollWidth > cell.clientWidth).length,
      );
      expect(cut).toBe(0);
    });
  });
}

test("the import can be done by keyboard, and the focus stays in the window", async ({ page }) => {
  const inWindow = () => page.evaluate(() => Boolean(document.activeElement?.closest("dialog")));
  /** Tab until the focus is there. */
  const tabTo = async (target: Locator) => {
    for (let presses = 0; presses < 25; presses++) {
      if (await target.evaluate((element) => element === document.activeElement)) return;
      await page.keyboard.press("Tab");
    }
    await expect(target).toBeFocused();
  };
  await page.goto("/");
  await openImport(page);
  const chooser = page.waitForEvent("filechooser");
  await tabTo(page.locator(FILE_INPUT));
  await page.keyboard.press("Enter");
  await (await chooser).setFiles({ name: "games.csv", mimeType: "text/csv", buffer: Buffer.from(`Mine\nHades: ${link(1)}\nCeleste: ${link(2)}`) });
  await expect(asList(page)).toBeChecked();
  expect(await inWindow()).toBe(true);

  await tabTo(page.getByRole("button", { name: "Continue" }));
  await page.keyboard.press("Enter");
  await expect(importRows(page)).toBeVisible();
  expect(await inWindow()).toBe(true);

  await tabTo(page.getByRole("button", { name: "Read it as a table instead" }));
  await page.keyboard.press("Enter");
  await expect(asTable(page)).toBeChecked();
  expect(await inWindow()).toBe(true);
  await tabTo(asTable(page));
  await page.keyboard.press("ArrowDown");
  await expect(asList(page)).toBeChecked();
  await expect(asList(page)).toBeFocused();

  await tabTo(page.getByRole("button", { name: "Continue" }));
  await page.keyboard.press("Enter");
  await tabTo(importRows(page));
  await page.keyboard.press("Enter");
  await expect(page.getByText("ready for enrichment")).toBeVisible();
  expect(await inWindow()).toBe(true);
});

test("the review says of a status what really happens to the game", async ({ page }) => {
  await chooseFile(
    page,
    [
      "Title,Status,Price,Currency",
      "Hades,Beaten,,",
      "Hades,Retired,,",
      "Fez,retired,5 kr,TRY",
      "Tunic,Someday,,",
      "Tunic,Playing,,",
      "Inside,On hold,,",
      "Inside,Paused,,",
    ].join("\n"),
  );
  await next(page);
  await expect(listed(page, "Values not understood")).toHaveText([
    'Status "Retired": 2 rows, new games get Backlog, unless another row gives the status.',
    'Currency "kr", as in "5 kr": 1 price, taken as TRY.',
    'Status "Someday": 1 row, another row gives the status.',
    'Status "On hold": 1 row, new games get Backlog.',
    'Status "Paused": 1 row, new games get Backlog.',
  ]);
  const shown = await readTable(page);
  expect(shown.map(([title, , status, , price]) => [title, status, price])).toEqual([
    ["Hades", "Beaten", "-"],
    ["Fez", "Backlog", "₺5"],
    ["Tunic", "Playing", "-"],
    ["Inside", "Backlog", "-"],
  ]);
  await finish(page);
  expect(sorted(await readSaved(page))).toEqual(sorted(shown));
  const { library } = await dumpStores(page);
  expect(library.flatMap((row) => Object.keys(row)).filter((key) => key.startsWith("row "))).toEqual([]);
});

test("a status is read only when the whole cell is a known word, and named otherwise", async ({ page }) => {
  await chooseFile(
    page,
    [
      "Title,Status",
      "A,Unplayed",
      "B,To be Played",
      "C,Completed",
      "D,IN_PROGRESS",
      "E,Dropped",
      "F,Played",
      "G,Unfinished",
      "H,Completed 40%",
      "I,✅ Done",
      "J,Playing (PC)",
      "K,-",
    ].join("\n"),
  );
  await next(page);
  await expect(listed(page, "Values not understood")).toHaveText(
    ["Played", "Unfinished", "Completed 40%", "✅ Done", "Playing (PC)"].map((word) => `Status "${word}": 1 row, new games get Backlog.`),
  );
  const shown = await readTable(page);
  expect(shown.map(([title, , status]) => `${title} ${status}`)).toEqual([
    "A Backlog", "B Backlog", "C Beaten", "D Playing", "E Abandoned", "F Backlog", "G Backlog", "H Backlog", "I Backlog", "J Backlog", "K Backlog",
  ]);
  await finish(page);
  expect(sorted(await readSaved(page))).toEqual(sorted(shown));
});

test("a price that says more than an amount is named, whatever the file's currency", async ({ page }) => {
  await chooseFile(
    page,
    [
      "Title,Price",
      '"A","20 (EUR, Steam)"',
      "B,50% of €20",
      "C,$9.99 50% off",
      "D,9.99 all in",
      "E,1.299.90",
      "F,5 Euro",
      "G,19.99 lira",
      "H,20 ($)",
      "I,7",
    ].join("\n"),
  );
  await page.getByLabel("Prices with no currency of their own are in").selectOption("TRY");
  await next(page);
  await expect(listed(page, "Values not understood")).toHaveText([
    ...["20 (EUR, Steam)", "50% of €20", "$9.99 50% off", "9.99 all in", "1.299.90"].map((price) => `Price "${price}": 1 row, new games get no price.`),
    'Currency "$", as in "20 ($)": 1 price, taken as TRY.',
  ]);
  const shown = await readTable(page);
  expect(shown.map((row) => row[4])).toEqual(["-", "-", "-", "-", "-", "€5", "₺19.99", "₺20", "₺7"]);
  await finish(page);
  expect(sorted(await readSaved(page))).toEqual(sorted(shown));
});

test("a free game asks for no currency, and leaves another row's amount", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { setPriceCurrency } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await setPriceCurrency("TRY");
  });
  // The label also holds the options, so its text goes on after the caption.
  const usualCurrency = page.getByLabel(/^Prices .* are in/);
  await chooseFile(page, "Title,Price\nA,5\nB,free\nC,F2P\nD,-");
  await expect(usualCurrency).toHaveValue("TRY");

  // The remark hides the price, but it still shows that the file has currencies.
  await back(page);
  await giveFile(page, "Title,Price\nA,5\nB,€20 (sale)");
  await expect(usualCurrency).toHaveValue("");

  await back(page);
  await giveFile(page, "Title,Price\nA,free\nA,€20\nB,€10\nB,gift\nC,Free\nD,gift (paid half)");
  await expect(picker(page, "Price")).toHaveValue("Price");
  await expect(usualCurrency).toHaveCount(0);
  await next(page);
  await expect(listed(page, "Values not understood")).toHaveText(['Price "gift (paid half)": 1 row, new games get no price.']);
  const shown = await readTable(page);
  expect(shown.map((row) => row[4])).toEqual(["€20", "€10", "0 (no currency)", "-"]);
  await finish(page);
  expect(sorted(await readSaved(page))).toEqual(sorted(shown));
});

test("the message about a reading that failed goes with Back", async ({ page }) => {
  await chooseFile(page, `Hades: ${link(1145360)}`);
  await next(page);
  await page.getByRole("button", { name: "Read it as a table instead" }).click();
  const message = page.getByText("This file can't be read as a table.");
  await expect(message).toBeVisible();
  await back(page);
  await expect(asList(page)).toBeChecked();
  await expect(message).toHaveCount(0);
  await asTable(page).click();
  await expect(message).toBeVisible();
  await back(page);
  await expect(message).toHaveCount(0);
});

test("a nested value in a JSON file is shown as it stands there", async ({ page }) => {
  await chooseFile(page, "Title\nHades\nCeleste");
  await back(page);
  await giveFile(page, JSON.stringify([{ title: "Hades" }, { title: "", notes: { score: 9 }, tags: ["a", "b"] }]), "games.json");
  await next(page);
  await expect(listed(page, "Rows without a title")).toHaveText(['notes: {"score":9}, tags: a,b']);
});

/** What a look-up finds for a game that is there, written while the review is open. */
for (const useFile of [false, true]) {
  test(`what a look-up finds meanwhile doesn't stop the import and is kept, ${useFile ? "with" : "without"} the file's values`, async ({ page }) => {
    await page.goto("/");
    await putGames(page, [{ id: "a", title: "Tunic", price: 5, currencyCode: "EUR" }, { id: "b", title: "Inside" }]);
    await chooseFile(page, "Title,Status,Price,Currency,Hours played\nTunic,Beaten,20,TRY,3\nInside,Playing,,,\nFez,Owned,3,EUR,");
    await next(page);
    if (useFile) await fileValues(page).check();
    const shown = await readTable(page);
    expect(shown[0]).toEqual(["Tunic", "PC", useFile ? "Beaten" : "Owned", "everyone", useFile ? "₺20" : "€5", "3"]);

    await page.evaluate(async () => {
      const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
      for (const id of ["a", "b"]) {
        await db.library.update(`entry-${id}`, { ttbMedianMainH: 12, ocScore: 81 });
        await db.identities.update(id, { ttbMedianMainH: 12, ttbSource: "hltb-local", mcScore: 85, criticScoreSource: "metacritic" });
      }
    });
    await finish(page);
    expect(sorted(await readSaved(page))).toEqual(sorted(shown));
    const { identities, library } = await dumpStores(page);
    for (const id of ["a", "b"]) {
      expect(library.find((row) => row.id === `entry-${id}`)).toMatchObject({ ttbMedianMainH: 12, ocScore: 81 });
      expect(identities.find((row) => row.id === id)).toMatchObject({ ttbMedianMainH: 12, ttbSource: "hltb-local", mcScore: 85 });
    }
  });
}

test("Update Steam prices waits while the review is on screen, and goes on when it is left", async ({ page }) => {
  await page.addInitScript(() => {
    const state = { asked: 0, answers: 0 };
    Object.assign(window, {
      __prices: state,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string) => {
          if (command.startsWith("plugin:")) return null;
          if (command !== "steam_get_price") throw `${command} is not mocked`;
          const turn = ++state.asked;
          while (state.answers < turn) await new Promise((done) => setTimeout(done, 20));
          return { currency: "TRY", initial: 5999, final_: 5999, discount_percent: 0 };
        },
      },
    });
  });
  const prices = () =>
    page.evaluate(() => (window as unknown as { __prices: { asked: number; answers: number } }).__prices);
  const answer = (upTo: number) =>
    page.evaluate((upTo) => void ((window as unknown as { __prices: { answers: number } }).__prices.answers = upTo), upTo);
  const priced = async () => (await dumpStores(page)).library.filter((row) => row.price === 59.99).length;

  await page.goto("/settings#sources");
  const titles = ["Tunic", "Inside", "Fez"];
  await putGames(page, titles.map((title) => ({ id: title, title })));
  await page.evaluate(async (titles) => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    for (const [index, title] of titles.entries()) await db.identities.update(title, { appid: index + 1 });
  }, titles);
  await page.getByRole("button", { name: "Update Steam prices" }).click();
  await expect.poll(async () => (await prices()).asked).toBe(1);
  await page.getByRole("link", { name: "Library", exact: true }).first().click();
  await openImport(page);
  await giveFile(page, `Title,Status\n${titles.map((title) => `${title},Beaten`).join("\n")}\nHades,Owned`);
  await next(page);
  expect((await readTable(page)).map((row) => row[4])).toEqual(["-", "-", "-", "-"]);

  // The first price is there but waits. It is saved once the window is closed, and the next one is asked for.
  await answer(1);
  await page.waitForTimeout(500);
  expect(await priced()).toBe(0);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await prices()).asked).toBe(2);
  expect(await priced()).toBe(1);

  await openImport(page);
  const shown = await readTable(page);
  expect(shown.map((row) => row[4]).sort()).toEqual(["-", "-", "-", "₺59.99"]);
  await answer(3);
  await page.waitForTimeout(500);
  expect(await priced()).toBe(1);
  await page.getByLabel("Start desktop enrichment after import").uncheck();
  await finish(page);
  await expect.poll(priced).toBe(3);
  const withoutPrice = (rows: string[][]) => sorted(rows.map((row) => row.filter((_, column) => column !== 4)));
  expect(withoutPrice(await readSaved(page))).toEqual(withoutPrice(shown));
});

test("every change that the review shows stops the import once, and the second press writes the new table", async ({ page }) => {
  test.slow();
  type Change = { game?: object; entry?: object; remove?: boolean; copy?: boolean };
  const changes: Record<string, Change> = {
    title: { game: { title: "TUNIC" } },
    platform: { game: { platform: "Windows PC" } },
    status: { entry: { status: "Playing" } },
    member: { entry: { memberId: "you" } },
    price: { entry: { price: 6 } },
    currency: { entry: { currencyCode: "TRY" } },
    "hours played": { entry: { playtimeForeverMin: 120 } },
    "the game deleted": { remove: true },
    "a second copy": { copy: true },
  };
  for (const [name, change] of Object.entries(changes)) {
    await test.step(name, async () => {
      await page.goto("/");
      await page.evaluate(async () => {
        const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
        await db.library.clear();
        await db.identities.clear();
      });
      await putGames(page, [{ id: "a", title: "Tunic", price: 5, currencyCode: "EUR", playtimeForeverMin: 60 }]);
      await chooseFile(page, "Title,Status,Price,Currency,Hours played\nTunic,Beaten,20,EUR,3\nFez,Owned,3,EUR,");
      await next(page);
      const first = await readTable(page);
      await page.evaluate(async ({ game, entry, remove, copy }) => {
        const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
        if (game) await db.identities.update("a", game);
        if (entry) await db.library.update("entry-a", entry);
        if (remove) await Promise.all([db.identities.delete("a"), db.library.delete("entry-a")]);
        if (copy) {
          await db.identities.put({ ...(await db.identities.get("a")), id: "b" });
          await db.library.put({ ...(await db.library.get("entry-a")), id: "entry-b", identityId: "b" });
        }
      }, change);

      const before = await dumpStores(page);
      await importRows(page).click();
      await expect(libraryChanged(page)).toBeVisible();
      expect(await dumpStores(page)).toEqual(before);
      const shown = await readTable(page);
      expect(shown).not.toEqual(first);
      await importRows(page).click();
      await expect(page.getByText("ready for enrichment")).toBeVisible();
      // The copies are named above the table and stay as they are.
      const copies = change.copy ? [first[0], first[0]].map((row) => row.with(5, "1")) : [];
      expect(sorted(await readSaved(page))).toEqual(sorted([...shown, ...copies]));
    });
  }
});

for (const { width, hasTouch } of [{ width: 1280, hasTouch: false }, { width: 375, hasTouch: true }]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 720 }, hasTouch });

    test("a picked row shows its whole title above the table", async ({ page }) => {
      const long = "The Long Journey of the Lighthouse Keeper: Anniversary Edition";
      expect(long).toHaveLength(62);
      const [one, two] = ["Kingdom Come: Deliverance", "Kingdom Come: Deliverance II"];
      const titles = [one, two, long, ...Array.from({ length: 60 }, (_, index) => `Game ${index}`), "The last one"];
      await chooseFile(page, `Title,Status,Price\n${titles.map((title) => `${title},Owned,€5`).join("\n")}`);
      await next(page);
      const region = page.getByRole("region", { name: "After the import" });
      const line = region.locator("xpath=preceding-sibling::p");
      const row = (index: number) => region.locator(`tr[data-index="${index}"]`);
      await expect(line).toHaveText("Pick a row to read its whole title.");
      await region.scrollIntoViewIfNeeded();
      const step = page.getByRole("group", { name: "Review & import" });
      const tableTop = async () => (await region.boundingBox())!.y + (await step.evaluate((element) => element.scrollTop));
      const top = await tableTop();
      const expectPicked = async (index: number) => {
        await expect(line).toHaveText(titles[index]);
        await expect(line).toBeInViewport({ ratio: 1 });
        expect(await line.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        await expect(region.locator("tr[aria-current]")).toHaveCount(1);
        await expect(row(index)).toHaveAttribute("aria-current", "true");
        // All of the row is in view, and not under the heading.
        await expect
          .poll(() =>
            row(index).evaluate((element) => {
              const box = element.getBoundingClientRect();
              const region = element.closest("[role=region]")!;
              const from = region.querySelector("thead")!.getBoundingClientRect().bottom;
              return box.top >= from - 1 && box.bottom <= region.getBoundingClientRect().top + region.clientHeight + 2;
            }),
          )
          .toBe(true);
        expect(await tableTop()).toBeCloseTo(top, 0);
      };

      for (const index of [0, 1, 2]) {
        await (hasTouch ? row(index).tap({ position: { x: 20, y: 15 } }) : row(index).click({ position: { x: 20, y: 15 } }));
        await expectPicked(index);
      }
      await page.keyboard.press("ArrowUp");
      await expectPicked(1);
      await page.keyboard.press("End");
      await expectPicked(titles.length - 1);
      // Up through more rows than fit, then on from the rows in view after scrolling.
      for (let index = titles.length - 2; index > titles.length - 14; index--) {
        await page.keyboard.press("ArrowUp");
        await expectPicked(index);
      }
      await region.evaluate((element) => (element.scrollTop = 20 * 37 + 10));
      await page.keyboard.press("ArrowUp");
      await expect(line).toHaveText(/^Game 2\d$/);
      await page.keyboard.press("Home");
      await expectPicked(0);
      await page.keyboard.press("ArrowDown");
      await expectPicked(1);
      // An arrow right after End goes on from the last row, although the browser is still scrolling.
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowUp");
      await expectPicked(titles.length - 2);
    });
  });
}

/** A real double click: the second press lands on whatever stands there by then. */
async function doubleClick(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2, { delay: 40 });
}

test("a double click does no more than a click", async ({ page }) => {
  await chooseFile(page, "Title,Status\nHades,Owned\nCeleste,Owned\nFez,Owned");
  await expect(picker(page, "Title *")).toHaveValue("Title");
  await doubleClick(page, page.getByRole("button", { name: "Continue" }));
  await expect(importRows(page)).toBeVisible();
  await page.waitForTimeout(300);
  await expect(importRows(page)).toBeVisible();
  await expect(page.getByLabel("Start desktop enrichment after import")).toBeChecked();
  expect((await dumpStores(page)).library).toHaveLength(0);

  await doubleClick(page, importRows(page));
  await expect(page.getByText("3 newly imported rows are ready for enrichment.")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByText("3 newly imported rows are ready for enrichment.")).toBeVisible();
  expect((await dumpStores(page)).library).toHaveLength(3);
});

test("the focus is visible after a new step by keyboard, and not after one by mouse", async ({ page }) => {
  const step = (name: string) => page.getByRole("dialog").getByRole("group", { name, exact: true });
  const ring = (target: Locator) => target.evaluate((element) => getComputedStyle(element).outlineStyle !== "none");
  await chooseFile(page, "Title,Status\nHades,Owned");
  await next(page);
  await expect(step("Review & import")).toBeFocused();
  expect(await ring(step("Review & import"))).toBe(false);
  await back(page);
  await page.getByRole("button", { name: "Continue" }).focus();
  await page.keyboard.press("Enter");
  await expect(step("Review & import")).toBeFocused();
  expect(await ring(step("Review & import"))).toBe(true);
  await importRows(page).focus();
  await page.keyboard.press("Enter");
  await expect(step("Enrich metadata")).toBeFocused();
  expect(await ring(step("Enrich metadata"))).toBe(true);
});
