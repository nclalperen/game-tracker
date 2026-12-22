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
  const titles = ["Celeste", "Hades", "Outer Wilds"];
  // A card's place inside the grid.
  const place = (title: string) =>
    card(page, title).evaluate(
      (el) => el.getBoundingClientRect().top - el.closest('[role="list"]')!.getBoundingClientRect().top,
    );
  const closedPlaces: number[] = [];
  for (const title of titles) closedPlaces.push(await place(title));
  for (const title of titles) {
    const top = (await card(page, title).boundingBox())!.y;
    await open(page, title);
    for (const name of ["Library snapshot", "Steam play history"]) {
      const box = card(page, title).getByRole("heading", { name }).locator("..");
      await expect.poll(async () => (await box.boundingBox())?.width).toBeGreaterThanOrEqual(400);
    }
    expect((await card(page, title).boundingBox())!.y).toBeCloseTo(top, 0);
    await open(page, title);
    // The rows below move back a couple of frames after the card closes: wait before reading the next place.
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

test("a price of 0 costs nothing per hour, whatever Steam asks today", async ({ page }) => {
  await openGames(page, [{ title: "Gift", game: { appid: 500, ttbMedianMainH: 10 }, entry: { price: 0 } }]);
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    const lastFetchedISO = new Date().toISOString();
    await db.steamPrices.put({ appid: 500, currency: "USD", initial: 4000, final: 4000, discountPercent: 0, lastFetchedISO });
  });
  await page.reload();
  await open(page, "Gift");
  await expect(fact(page, "Gift", "Steam price now")).toHaveText("$40");
  await expect(fact(page, "Gift", "You paid")).toHaveText("Free");
  await expect(fact(page, "Gift", "Cost per hour")).toHaveText("—");
});

const numbered = (count: number): Game[] =>
  Array.from({ length: count }, (_, index) => ({ title: `Game ${String(index).padStart(2, "0")}` }));

const opener = (page: Page, title: string) => card(page, title).getByRole("button", { name: title, exact: true });

const titleTop = (page: Page, title: string) => opener(page, title).evaluate((el) => el.getBoundingClientRect().top);

/** Opens a game that is on screen and waits until its details are there and nothing moves any more. */
async function openAndSettle(page: Page, title: string) {
  await opener(page, title).click();
  await expect(fact(page, title, "You paid")).toBeVisible();
  await page.waitForTimeout(1200);
}

for (const [width, height, columns] of [
  [1280, 800, 3],
  [1024, 768, 2],
  [768, 1024, 2],
  [375, 812, 1],
] as const) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height } });

    test("the title of a second opened game stays where it was clicked", async ({ page }) => {
      await openGames(page, numbered(41));
      const row = columns * 3;
      // The next game in the same row, one in the next row, and one from the end of the row after that.
      for (const second of [...(columns > 1 ? [row + 1] : []), row + columns, row + columns * 3 - 1]) {
        const titles = [row, second].map((index) => `Game ${String(index).padStart(2, "0")}`);
        await page.reload();
        await openAndSettle(page, titles[0]);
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
  // Rows of three: 03, 04 and 05 are the second one.
  for (const [opened, next] of [["Game 04", "Game 03"], ["Game 05", "Game 03"]]) {
    await openAndSettle(page, opened);
    await opener(page, opened).focus();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("button", { name: "Edit Game 02" })).toBeFocused();
    await expect(page.getByRole("button", { name: "Edit Game 02" })).toBeInViewport();

    await card(page, opened).getByRole("tab").last().focus();
    const outside = () =>
      page.evaluate((title) => {
        const article = document.activeElement?.closest("article");
        const name = article?.querySelector(".game-card__open")?.textContent ?? "none";
        return name === title ? null : name;
      }, opened);
    for (let step = 0; step < 5 && (await outside()) === null; step++) await page.keyboard.press("Tab");
    expect(await outside()).toBe(next);
    await expect(opener(page, next)).toBeFocused();

    // Closing puts the game back in its place and leaves the keyboard on its title.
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
    await page.getByRole("button", { name: "Show as table" }).click();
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
  await expect(fact(page, "Hades", "Time to beat")).toHaveText("20h");
  await expect(fact(page, "Hades", "TTB source")).toHaveText("-");
});
