import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { dumpStores, useDownloads } from "./data-helpers";

/** Opens the import wizard on an empty library and gives it a file. */
async function chooseFile(page: Page, content: string, name = "games.csv") {
  await page.goto("/");
  await page.getByRole("button", { name: "Choose a file" }).click();
  await page.locator('input[type="file"][accept=".csv,.json"]').setInputFiles({
    name,
    mimeType: "text/csv",
    buffer: Buffer.from(content),
  });
}

async function importRows(page: Page) {
  await page.getByRole("button", { name: "Import rows" }).click();
  await expect(page.getByText("newly imported rows are ready")).toBeVisible();
}

/** The parts of the library that a CSV file carries, as the app shows them. */
async function readLibrary(page: Page) {
  const { identities, library } = await dumpStores(page);
  return library
    .map((row) => {
      const identity = identities.find((entry) => entry.id === row.identityId);
      return {
        title: identity?.title,
        platform: identity?.platform,
        status: row.status,
        price: row.price ?? null,
        currency: row.currencyCode ?? null,
        minutesPlayed: row.playtimeForeverMin ?? null,
        hoursToBeat: identity?.ttbMedianMainH ?? row.ttbMedianMainH ?? null,
        openCritic: row.ocScore ?? null,
      };
    })
    .sort((a, b) => String(a.title).localeCompare(String(b.title)));
}

// Each label also holds its options, so find the picker by the caption alone.
const picker = (page: Page, caption: string) =>
  page.locator("label").filter({ has: page.getByText(caption, { exact: true }).and(page.locator("span")) }).locator("select");

test("a plain list names the lines without a link and takes the ticked ones along", async ({ page }) => {
  await chooseFile(
    page,
    ["Yes, Your Grace: https://store.steampowered.com/app/1115690", "Wanted this year", "Clair Obscur: Expedition 33"].join("\n"),
  );
  await page.getByRole("button", { name: "Continue" }).click();
  const unsure = page.getByRole("group", { name: "These 2 lines have no link." });
  await expect(unsure.getByLabel("Clair Obscur: Expedition 33")).toBeChecked();
  await unsure.getByLabel("Wanted this year").uncheck();
  await expect(page.getByText("2 identities and 2 library rows detected.")).toBeVisible();
  await importRows(page);
  await expect(page.getByText("2 newly imported rows are ready")).toBeVisible();

  expect((await readLibrary(page)).map((row) => row.title)).toEqual(["Clair Obscur: Expedition 33", "Yes, Your Grace"]);
  expect((await dumpStores(page)).identities).toHaveLength(2);
});

test("a line stays unticked after going back, but not in another file", async ({ page }) => {
  const lines = ["Hades: https://store.steampowered.com/app/1145360", "Wanted this year", "Limbo"];
  await chooseFile(page, lines.join("\n"));
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Wanted this year").uncheck();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByLabel("Wanted this year")).not.toBeChecked();
  await expect(page.getByLabel("Limbo")).toBeChecked();
  await expect(page.getByText("2 identities and 2 library rows detected.")).toBeVisible();

  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.locator('input[type="file"][accept=".csv,.json"]').setInputFiles({
    name: "other.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([lines[0], "Celeste", "Tunic"].join("\n")),
  });
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByLabel("Celeste")).toBeChecked();
  await expect(page.getByText("3 identities and 3 library rows detected.")).toBeVisible();
});

test("a price keeps the currency written next to it", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Currency for new prices").selectOption("TRY");
  await chooseFile(page, "Title,Price\nA,€12.50\nB,20 TL\nC,USD 5\nD,$5\n");
  // "$" stands for several currencies, so the usual one is not assumed.
  const currency = page.getByLabel("Prices with no currency of their own are in");
  await expect(currency).toHaveValue("");
  await currency.selectOption("TRY");
  await page.getByRole("button", { name: "Continue" }).click();
  await importRows(page);

  expect((await readLibrary(page)).map((row) => [row.title, row.price, row.currency])).toEqual([
    ["A", 12.5, "EUR"],
    ["B", 20, "TRY"],
    ["C", 5, "USD"],
    ["D", 5, "TRY"],
  ]);
});

test("a Metacritic column is not taken for OpenCritic", async ({ page }) => {
  await chooseFile(page, "Title,Metacritic,User score\nHades,93,88\n");
  await expect(picker(page, "OpenCritic score")).toHaveValue("");
  await expect(page.getByText("Not imported: Metacritic, User score")).toBeVisible();
});

test("the exported game list gives the same library back", async ({ page, browser, baseURL }) => {
  await useDownloads(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Where are your games now?" })).toBeVisible();
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    const games = [
      ["Yes, Your Grace", "PC", { status: "Owned", price: 12.5, currencyCode: "EUR", playtimeForeverMin: 1 }],
      ['The 7" Record', "Switch", { status: "Playing", price: 1299, currencyCode: "TRY", playtimeForeverMin: 6007 }],
      ["Steins;Gate", "PlayStation", { status: "Beaten", price: 5, playtimeForeverMin: 0, services: ["Steam", "Game Pass"] }],
      ["Half-Life", "Xbox", { status: "Abandoned", playtimeForeverMin: 59, ttbMedianMainH: 11.383, mcScore: 96 }],
      ["Celeste", "Android", { status: "Wishlist", price: 0, currencyCode: "USD", ttbMedianMainH: 8 }],
      ["Warhammer 40,000: Mechanicus", "PC", { status: "Backlog", price: 1.125, currencyCode: "KWD" }],
      ["Same | One", "PC", { status: "Owned" }],
      ["Same | Two", "PC", { status: "Beaten" }],
    ] as const;
    await db.identities.bulkAdd(
      games.map(([title, platform], index) => ({ id: `i${index}`, title, platform, ...(index === 5 ? { ttbMedianMainH: 24.5 } : {}) })),
    );
    await db.library.bulkAdd(games.map(([, , row], index) => ({ id: `l${index}`, identityId: `i${index}`, memberId: "everyone", ...row })));
  });
  const before = await readLibrary(page);
  expect(before).toHaveLength(8);

  await page.goto("/settings#keys");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export games as CSV" }).click();
  const file = await readFile(await (await download).path(), "utf8");

  const context = await browser.newContext({ baseURL });
  const other = await context.newPage();
  await other.goto("/");
  await other.getByLabel("Currency for new prices").selectOption("PLN");
  await chooseFile(other, file);
  await expect(picker(other, "Account / Store")).toHaveValue("accountId");
  await other.getByRole("button", { name: "Continue" }).click();
  await importRows(other);
  expect(await readLibrary(other)).toEqual(before);
  await context.close();
});
