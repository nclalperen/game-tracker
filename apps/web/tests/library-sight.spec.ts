import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 800 } });

const card = (page: Page, title: string) =>
  page.getByRole("article").filter({ has: page.getByRole("button", { name: title, exact: true }) });

/** The opened game: beside the grid when there is room, otherwise over the whole screen. */
const details = (page: Page, title: string) =>
  page
    .getByRole("complementary", { name: `${title} details` })
    .or(page.getByRole("dialog", { name: `${title} details` }));

const fact = (page: Page, title: string, label: string) =>
  details(page, title).locator("dl > div").filter({ hasText: label }).locator("dd");

const isOpen = (page: Page, title: string) =>
  expect(details(page, title).getByRole("heading", { level: 2, name: title, exact: true })).toBeVisible();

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

test("an opened game has room for its details, wherever it is in its row", async ({ page }) => {
  await openSamples(page);
  const titles = ["Celeste", "Hades", "Outer Wilds"];
  // A card's place inside the grid.
  const place = (title: string) =>
    card(page, title).evaluate(
      (el) => el.getBoundingClientRect().top - el.closest('[role="list"]')!.getBoundingClientRect().top,
    );
  const closedPlaces: number[] = [];
  for (const title of titles) closedPlaces.push(await place(title));
  for (const title of titles) {
    await open(page, title);
    for (const box of [details(page, title).locator("header"), details(page, title).getByRole("heading", { name: / to beat$/ }).locator("../..")]) {
      await expect.poll(async () => (await box.boundingBox())?.width).toBeGreaterThanOrEqual(400);
    }
    await expect(card(page, title)).toBeInViewport({ ratio: 1 });
    await open(page, title);
    // The grid gets its whole width back a little after the details close: wait before opening the next game.
    for (const [index, other] of titles.entries()) {
      await expect.poll(() => place(other)).toBeCloseTo(closedPlaces[index], 0);
    }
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
  await page.getByRole("button", { name: "List", exact: true }).click();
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
    await isOpen(page, title);
    expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");
    // A phone keeps the choice of view together with the filters.
    await page.getByRole("button", { name: "Filters" }).click();
    await page.getByRole("button", { name: "List", exact: true }).click();
    await expect(page.getByRole("rowheader", { name: title })).toBeVisible();
    expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
  });
});

test("a price of 0 says Free in the table and in the details", async ({ page }) => {
  await openGames(page, [{ title: "Gift", entry: { price: 0 } }]);
  await open(page, "Gift");
  await expect(fact(page, "Gift", "You paid")).toHaveText("Free");
  await page.getByRole("button", { name: "List", exact: true }).click();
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
    await expect(details(page, title).getByRole("heading", { name: `${hours} to beat` })).toBeVisible();
    await expect(details(page, title).getByText(label, { exact: true })).toBeVisible();
    await open(page, title);
  };
  await source("From my sheet", "14 h", "Your own");
  await source("Looked up", "9 h", "From HLTB");

  // Saving the entry moves its hours to the game. They are still the person's own.
  await open(page, "From my sheet");
  await details(page, "From my sheet").getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit From my sheet" });
  await dialog.getByRole("combobox", { name: "Status" }).selectOption("Playing");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await open(page, "From my sheet");
  await source("From my sheet", "14 h", "Your own");
});

test("a played game still says where its hours to beat come from", async ({ page }) => {
  const played = { status: "Playing", playtimeForeverMin: 120 };
  await openGames(page, [
    { title: "Own", game: { ttbMedianMainH: 14 }, entry: played },
    { title: "Looked up", game: { ttbMedianMainH: 9, ttbSource: "html" }, entry: played },
    { title: "Ticked", game: { ttbMedianMainH: 5, ttbSource: "rawg" } },
    { title: "sample-game", game: { ttbMedianMainH: 5 }, entry: played },
  ]);
  const label = (title: string) => details(page, title).getByText(/^Hours to beat: /);
  await open(page, "Own");
  await expect(details(page, "Own").getByRole("heading", { name: "12 h left" })).toBeVisible();
  await expect(label("Own")).toHaveText("Hours to beat: Your own");
  await open(page, "Looked up");
  await expect(details(page, "Looked up").getByRole("heading", { name: "7 h left" })).toBeVisible();
  await expect(label("Looked up")).toHaveText("Hours to beat: From HLTB");

  await open(page, "Ticked");
  await expect(details(page, "Ticked").getByText("From RAWG", { exact: true })).toBeVisible();
  await expect(label("Ticked")).toHaveCount(0);
  await details(page, "Ticked").getByRole("button", { name: "Use this plan" }).click();
  await details(page, "Ticked").getByLabel("Sitting 1").check();
  await expect(details(page, "Ticked").getByRole("heading", { name: "4 h left" })).toBeVisible();
  await expect(label("Ticked")).toHaveText("Hours to beat: From RAWG");

  // The hours of sample games are nobody's.
  await open(page, "sample-game");
  await expect(details(page, "sample-game").getByRole("heading", { name: "3 h left" })).toBeVisible();
  await expect(label("sample-game")).toHaveCount(0);
});

test("a price of 0 costs nothing per hour, whatever Steam asks today", async ({ page }) => {
  await openGames(page, [{ title: "Gift", game: { appid: 500, ttbMedianMainH: 10 }, entry: { price: 0 } }]);
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    const lastFetchedISO = new Date().toISOString();
    await db.steamPrices.put({ appid: 500, currency: "USD", initial: 4000, final: 4000, discountPercent: 0, lastFetchedISO });
  });
  await page.reload();
  await open(page, "Gift");
  await expect(fact(page, "Gift", "Price now")).toHaveText("$40");
  await expect(fact(page, "Gift", "You paid")).toHaveText("Free");
  await expect(fact(page, "Gift", "Per hour")).toHaveCount(0);
});

const numbered = (count: number): Game[] =>
  Array.from({ length: count }, (_, index) => ({ title: `Game ${String(index).padStart(2, "0")}` }));

const opener = (page: Page, title: string) => card(page, title).getByRole("button", { name: title, exact: true });

const titleTop = (page: Page, title: string) => opener(page, title).evaluate((el) => el.getBoundingClientRect().top);

/** Opens a game that is on screen and waits until its details are there and nothing moves any more. */
async function openAndSettle(page: Page, title: string) {
  await opener(page, title).click();
  await isOpen(page, title);
  await page.waitForTimeout(1200);
}

for (const [width, height, columns] of [
  [1280, 800, 4],
  [1024, 768, 5],
  [768, 1024, 5],
  [375, 812, 3],
] as const) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height } });

    test("the title of a second opened game stays where it was clicked", async ({ page }) => {
      await openGames(page, numbered(60));
      const row = columns * 3;
      // The next game in the same row, one in the next row, and one from the end of the row after that.
      for (const second of [...(columns > 1 ? [row + 1] : []), row + columns, row + columns * 3 - 1]) {
        const titles = [row, second].map((index) => `Game ${String(index).padStart(2, "0")}`);
        await page.goto("/");
        await openAndSettle(page, titles[0]);
        // Without room beside the grid the first game has to be closed to reach the second one.
        if (width < 1240) await page.keyboard.press("Escape");
        await opener(page, titles[1]).evaluate((el) => el.scrollIntoView({ block: "center" }));
        await page.waitForTimeout(300);
        const before = await titleTop(page, titles[1]);
        await openAndSettle(page, titles[1]);
        await expect(opener(page, titles[1])).toBeInViewport({ ratio: 1 });
        expect(Math.abs((await titleTop(page, titles[1])) - before)).toBeLessThanOrEqual(2);
      }
    });
  });
}

test("Tab goes through the games in the order they are seen", async ({ page }) => {
  await openGames(page, numbered(12));
  for (const [before, opened, after] of [["Game 03", "Game 04", "Game 05"], ["Game 04", "Game 05", "Game 06"]]) {
    await openAndSettle(page, opened);
    await opener(page, opened).focus();
    await page.keyboard.press("Shift+Tab");
    await expect(opener(page, before)).toBeFocused();
    await expect(opener(page, before)).toBeInViewport();
    await page.keyboard.press("Tab");
    await expect(opener(page, opened)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(opener(page, after)).toBeFocused();

    // The details stand to the right of every game, so they come after the last one.
    await opener(page, "Game 11").focus();
    await page.keyboard.press("Tab");
    await expect(details(page, opened).getByRole("button", { name: "Close details" })).toBeFocused();

    // Closing leaves the keyboard on the game's title.
    await opener(page, opened).focus();
    await page.keyboard.press("Enter");
    await expect(opener(page, opened)).toHaveAttribute("aria-expanded", "false");
    await expect(opener(page, opened)).toBeFocused();
    await expect(page.getByRole("article").nth(4)).toContainText("Game 04");
  }
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the Edit column has an edge of its own, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await openSamples(page);
    await page.getByRole("button", { name: "List", exact: true }).click();
    const cell = page.getByRole("cell", { name: "Edit Hades" });
    await expect(cell).toBeVisible();
    const { x, y, height } = (await cell.boundingBox())!;
    // The strip beside the column, without the lines between the rows. Plain table is one single colour there.
    const strip = await page.screenshot({ clip: { x: x - 6, y: y + 6, width: 6, height: height - 12 } });
    const colors = await page.evaluate(async (png) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
      const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
      canvas.drawImage(image, 0, 0);
      return new Set(new Uint32Array(canvas.getImageData(0, 0, image.width, image.height).data.buffer)).size;
    }, strip.toString("base64"));
    expect(colors).toBeGreaterThan(2);
  });
}

test("the hours of sample games are not called your own", async ({ page }) => {
  await openSamples(page);
  await open(page, "Hades");
  await expect(details(page, "Hades").getByRole("heading", { name: "20 h to beat" })).toBeVisible();
  await expect(details(page, "Hades").getByText(/^Your own$|^From /)).toHaveCount(0);
});
