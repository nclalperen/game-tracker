import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 800 } });

const card = (page: Page, title: string) =>
  page.getByRole("article").filter({ has: page.getByRole("button", { name: title, exact: true }) });

const fact = (page: Page, title: string, label: string) =>
  card(page, title).locator("dl > div").filter({ hasText: label }).locator("dd");

const open = (page: Page, title: string) =>
  card(page, title).getByRole("button", { name: title, exact: true }).click();

const sidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

async function openSamples(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Look around with sample games" }).click();
  await expect(card(page, "Hades")).toBeVisible();
}

type Game = { title: string; game?: object; entry?: object };

async function openGames(page: Page, games: Game[]) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Where are your games now?" })).toBeVisible();
  await page.evaluate(async (games) => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.identities.bulkPut(games.map(({ title, game }) => ({ id: title, title, platform: "PC", ...game })));
    await db.library.bulkPut(
      games.map(({ title, entry }) => ({ id: title, identityId: title, status: "Backlog", ...entry })),
    );
  }, games);
  await page.reload();
}

test("an opened game has room for both boxes, wherever it is in its row", async ({ page }) => {
  await openSamples(page);
  for (const title of ["Celeste", "Hades", "Outer Wilds"]) {
    const top = (await card(page, title).boundingBox())!.y;
    await open(page, title);
    for (const name of ["Library snapshot", "Steam play history"]) {
      const box = card(page, title).getByRole("heading", { name }).locator("..");
      await expect.poll(async () => (await box.boundingBox())?.width).toBeGreaterThanOrEqual(400);
    }
    expect((await card(page, title).boundingBox())!.y).toBeCloseTo(top, 0);
    await open(page, title);
  }
});

test("Edit is in sight in the table without scrolling sideways", async ({ page }) => {
  await openGames(page, [
    {
      title: "A game with a name that is long enough to fill its whole column",
      game: { platform: "PlayStation", ocScore: 90, mcScore: 91, ttbMedianMainH: 12 },
      entry: { price: 1499.9, acquiredAt: "2026-01-02" },
    },
  ]);
  await page.getByRole("button", { name: "Show as table" }).click();
  const table = page.getByRole("region", { name: "Library table" });
  const edit = table.getByRole("button", { name: /^Edit / }).first();
  await expect(edit).toBeInViewport({ ratio: 1 });
  expect(await table.evaluate((box) => box.scrollWidth > box.clientWidth && box.scrollLeft === 0)).toBe(true);
  // Nothing may lie on top of it either: a click has to reach the button.
  await edit.click({ trial: true });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("a 30-letter word does not widen the page", async ({ page }) => {
    const title = "W".repeat(30);
    await openGames(page, [{ title }]);
    await expect(card(page, title)).toBeVisible();
    expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
    await open(page, title);
    await expect(fact(page, title, "You paid")).toBeVisible();
    expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Show as table" }).click();
    await expect(page.getByRole("rowheader", { name: title })).toBeVisible();
    expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
  });
});

test("a price of 0 says Free on the card, in the table and in the details", async ({ page }) => {
  await openGames(page, [{ title: "Gift", entry: { price: 0 } }]);
  await expect(card(page, "Gift").getByRole("listitem").getByText("Free", { exact: true })).toBeVisible();
  await open(page, "Gift");
  await expect(fact(page, "Gift", "You paid")).toHaveText("Free");
  await page.getByRole("button", { name: "Show as table" }).click();
  await expect(page.getByRole("cell", { name: "Free", exact: true })).toBeVisible();
});

test("hours from a spreadsheet are your own, looked-up hours say HLTB", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Choose a file" }).click();
  await page.locator('input[type="file"][accept=".csv,.json"]').setInputFiles({
    name: "games.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Title,Platform,HowLongToBeat main\nFrom my sheet,PC,14\nLooked up,PC,\n"),
  });
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Import rows" }).click();
  await expect(page.getByText("ready for enrichment")).toBeVisible();
  // What a look-up leaves on the game and on the entry.
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    const { id } = await db.identities.filter((game: { title: string }) => game.title === "Looked up").first();
    await db.identities.update(id, { ttbMedianMainH: 9, ttbSource: "hltb-local" });
    await db.library.where("identityId").equals(id).modify({ ttbMedianMainH: 9 });
  });
  await page.goto("/");
  const source = async (title: string, hours: string, label: string) => {
    await open(page, title);
    await expect(fact(page, title, "Time to beat")).toHaveText(hours);
    await expect(fact(page, title, "TTB source")).toHaveText(label);
    await open(page, title);
  };
  await source("From my sheet", "14h", "Your own");
  await source("Looked up", "9h", "HLTB");

  // Saving the entry moves its hours to the game. They are still the person's own.
  await page.getByRole("button", { name: "Edit From my sheet" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit From my sheet" });
  await dialog.getByRole("combobox", { name: "Status" }).selectOption("Playing");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await source("From my sheet", "14h", "Your own");
});
