import { expect, test, type Page } from "@playwright/test";

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const PAGES = ["/", "/explore", "/wishlist", "/deals", "/suggestions", "/settings"];

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__TAURI_INTERNALS__ = (window as any).__TAURI_INTERNALS__ ?? {};
    (window as any).__TAURI_METADATA__ = (window as any).__TAURI_METADATA__ ?? {};
  });
  // Tests never use the network: Steam pictures are a single pixel and RAWG is unreachable.
  await page.route(/steamstatic\.com/, (route) => route.fulfill({ contentType: "image/png", body: PIXEL }));
  await page.route(/api\.rawg\.io/, (route) => route.abort());
});

/** Opens the library with the four sample games in it. */
async function openSamples(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Look around with sample games" }).click();
  await expect(card(page, "Hades")).toBeVisible();
}

/** Fills the library with numbered games, so any size can be tested. */
async function seedLibrary(page: Page, count: number) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Where are your games now?" })).toBeVisible();
  await page.evaluate(async (total) => {
    const [{ name }] = await indexedDB.databases();
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name!);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(["identities", "library"], "readwrite");
    for (let index = 0; index < total; index += 1) {
      const id = String(index).padStart(4, "0");
      tx.objectStore("identities").put({ id: `t${id}`, title: `Test Game ${id}`, platform: "PC" });
      tx.objectStore("library").put({
        id: `e${id}`,
        identityId: `t${id}`,
        memberId: "you",
        status: index % 2 ? "Beaten" : "Backlog",
        price: index + 1,
        currencyCode: "EUR",
        ttbMedianMainH: 10,
      });
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, count);
  await page.reload();
}

const card = (page: Page, title: string) =>
  page.getByRole("article").filter({ has: page.getByRole("button", { name: title, exact: true }) });

test("every page opens from the navigation", async ({ page }) => {
  await openSamples(page);
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();

  await nav.getByRole("link", { name: "Explore" }).click();
  await expect(page.getByText("Trending")).toBeVisible();
  await nav.getByRole("link", { name: "Wishlist" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /wishlist/i })).toBeVisible();
  await nav.getByRole("link", { name: "Deals" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /deals/i })).toBeVisible();
  await nav.getByRole("link", { name: "Suggestions" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "What should I play next?" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Top pick" })).toBeVisible();
  await nav.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: /settings/i }).first()).toBeVisible();
});

test("covers show on the first launch", async ({ page }) => {
  await openSamples(page);
  const cover = card(page, "Hades").getByRole("img", { name: "Hades cover" });
  await expect(cover).toBeVisible();
  await expect.poll(() => cover.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  expect(await page.evaluate(() => localStorage.getItem("covers_enabled"))).toBeNull();
});

test("covers stay off when they are turned off", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("covers_enabled", "0"));
  await openSamples(page);
  await expect(card(page, "Hades").getByRole("img", { name: "Hades, no cover" })).toBeVisible();
});

test("a game opens with its local data when RAWG is missing", async ({ page }) => {
  await openSamples(page);
  const game = card(page, "Hades");
  await game.getByRole("button", { name: "Hades", exact: true }).click();
  await expect(game.getByText("You paid")).toBeVisible();
  await expect(game.getByText("$24.99").first()).toBeVisible();
  await expect(game.getByRole("heading", { name: "Finish planner" })).toBeVisible();
  await expect(page.getByText(/unable to load/i)).toHaveCount(0);

  await expect(game.getByText(/sittings of up to 1 h, the time set on Suggestions/)).toBeVisible();
  await game.getByRole("button", { name: "Build plan" }).click();
  await game.getByRole("checkbox", { name: /^Sitting 1 / }).check();
  await expect(game.getByText(/^1 of \d+ sittings done, about .* left\.$/)).toBeVisible();
  await expect(game.getByRole("checkbox", { name: /^Sitting 1 / })).toBeChecked();
});

test("cards and table only render what is near the screen", async ({ page }) => {
  await seedLibrary(page, 3000);
  await expect(page.getByText("3,000 games")).toBeVisible();
  expect(await page.getByRole("article").count()).toBeLessThan(40);

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(card(page, "Test Game 2999")).toBeVisible();
  expect(await page.getByRole("article").count()).toBeLessThan(40);

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole("button", { name: "Show as table" }).click();
  await expect(page.getByRole("rowheader", { name: "Test Game 0000" })).toBeVisible();
  expect(await page.getByRole("row").count()).toBeLessThan(60);
});

test("search, filters and sorting work together", async ({ page }) => {
  await seedLibrary(page, 40);
  await page.getByRole("searchbox", { name: "Search titles" }).fill("game 000");
  await expect(page.getByText("10 games")).toBeVisible();
  await page.getByRole("combobox", { name: "Status" }).selectOption("Beaten");
  await expect(page.getByText("5 games")).toBeVisible();

  await page.getByRole("button", { name: "Show as table" }).click();
  const price = page.getByRole("columnheader", { name: "Price", exact: true });
  await price.getByRole("button").click();
  await price.getByRole("button").click();
  await expect(price).toHaveAttribute("aria-sort", "descending");
  await expect(page.getByRole("rowheader").first()).toHaveText("Test Game 0009");

  // Cards follow the order chosen in the table.
  await page.getByRole("button", { name: "Show as cards" }).click();
  await expect(page.getByRole("article").first()).toContainText("Test Game 0009");

  await page.getByRole("searchbox", { name: "Search titles" }).fill("nothing like this");
  await expect(page.getByText("No games match these filters.")).toBeVisible();
});

test("editing keeps an unknown price unknown and closes with the focus back", async ({ page }) => {
  await openSamples(page);
  const title = "Ori and the Will of the Wisps";
  const edit = page.getByRole("button", { name: `Edit ${title}` });
  await edit.click();
  const dialog = page.getByRole("dialog", { name: `Edit ${title}` });
  await expect(dialog.getByRole("spinbutton", { name: "Price you paid" })).toHaveValue("");
  await dialog.getByRole("combobox", { name: "Status" }).selectOption("Beaten");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(card(page, title).getByText("Beaten")).toBeVisible();
  await expect(card(page, title).getByText(/free|currency/i)).toHaveCount(0);

  await edit.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(edit).toBeFocused();
});

test("an empty library asks where the games are and shows no filters", async ({ page }) => {
  page.on("dialog", (prompt) => prompt.accept());
  await openSamples(page);
  for (const title of ["Hades", "Ori and the Will of the Wisps", "Celeste", "Outer Wilds"]) {
    await page.getByRole("button", { name: `Edit ${title}` }).click();
    await page.getByRole("button", { name: "Delete game" }).click();
    await expect(card(page, title)).toHaveCount(0);
  }
  await expect(page.getByRole("heading", { name: "Where are your games now?" })).toBeVisible();
  await expect(page.getByRole("searchbox")).toHaveCount(0);
});

test("a price is saved with the currency that was chosen", async ({ page }) => {
  await openSamples(page);
  await page.getByRole("button", { name: "Edit Hades" }).click();
  await page.getByRole("combobox", { name: "Currency" }).selectOption("EUR");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(card(page, "Hades").getByText("€24.99")).toBeVisible();
});

test("deleting a game asks first", async ({ page }) => {
  await openSamples(page);
  await page.getByRole("button", { name: "Edit Hades" }).click();
  page.once("dialog", (prompt) => prompt.dismiss());
  await page.getByRole("button", { name: "Delete game" }).click();
  await expect(page.getByRole("dialog", { name: "Edit Hades" })).toBeVisible();
  page.once("dialog", (prompt) => prompt.accept());
  await page.getByRole("button", { name: "Delete game" }).click();
  await expect(card(page, "Hades")).toHaveCount(0);
});

test("the library works with the keyboard", async ({ page }) => {
  await openSamples(page);
  await page.reload();
  await expect(card(page, "Hades")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();

  const open = card(page, "Hades").getByRole("button", { name: "Hades", exact: true });
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(open).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Space");
  await expect(open).toHaveAttribute("aria-expanded", "false");
});

test("importing starts from the library and nothing there wipes it", async ({ page }) => {
  await openSamples(page);
  await expect(page.getByRole("button", { name: /clear profile/i })).toHaveCount(0);
  await page.getByRole("button", { name: "Import games" }).click();
  await expect(page.getByRole("dialog", { name: "Import Library" })).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  for (const path of PAGES) {
    test(`${path} does not scroll sideways`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole("main")).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  }

  test("a wishlist with games keeps its table in a scroll box", async ({ page }) => {
    await page.goto("/wishlist");
    await expect(page.getByText("No wishlisted games yet.")).toBeVisible();
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("game-tracker");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const tx = db.transaction("wishlists", "readwrite");
      for (const [appid, title] of [[990001, "First Test Game"], [990002, "Second Test Game"]] as const) {
        tx.objectStore("wishlists").put({
          appid,
          title,
          addedAtISO: "2026-01-02T03:04:05.000Z",
          source: "user",
          currency: "EUR",
          initial: 1999,
          final: 999,
          discountPercent: 50,
          lastFetchedISO: "2026-01-02T03:04:05.000Z",
        });
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    });
    await page.reload();
    await expect(page.getByRole("row")).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

    const actions = page.getByRole("columnheader", { name: "Actions" });
    await expect(actions).not.toBeInViewport();
    await page.getByRole("region", { name: "Wishlist games" }).hover();
    await page.mouse.wheel(1000, 0);
    await expect(actions).toBeInViewport({ ratio: 1 });
    await page.getByRole("row", { name: /First Test Game/ }).getByRole("button", { name: "Remove manual" }).click();
    await expect(page.getByRole("row")).toHaveCount(2);
    expect(await page.evaluate(() => window.scrollX)).toBe(0);
  });
});
