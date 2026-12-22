import { expect, test, type Page } from "@playwright/test";
import { openSuggestions } from "./suggestions-library";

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

/** Scrolls down until the grid has drawn this game, because it only draws what is near the screen. */
async function scrollToGame(page: Page, title: string) {
  await expect(async () => {
    if (!(await card(page, title).count())) await page.evaluate(() => window.scrollBy(0, 500));
    await expect(card(page, title)).toBeVisible({ timeout: 100 });
  }).toPass();
  await card(page, title).scrollIntoViewIfNeeded();
}

/** Opens a game from the grid and returns its details, wherever they are shown. */
async function openGame(page: Page, title: string) {
  await card(page, title).getByRole("button", { name: title, exact: true }).click();
  const details = page.getByRole("complementary", { name: `${title} details` });
  await expect(details.getByRole("heading", { level: 2, name: title })).toBeVisible();
  return details;
}

test("a game opens with its local data when RAWG is missing", async ({ page }) => {
  await openSamples(page);
  const details = await openGame(page, "Hades");
  await expect(details.getByText("20 h to beat")).toBeVisible();
  await expect(details.getByText("PC, on Steam")).toBeVisible();
  await expect(details.getByText("$24.99")).toBeVisible();
  await expect(details.getByText("RAWG did not answer, so the description and pictures may be missing.")).toBeVisible();
  await expect(page.getByText(/unable to load/i)).toHaveCount(0);

  await expect(details.getByText(/sittings of up to 1 h, the time set on Suggestions/)).toBeVisible();
  await details.getByRole("button", { name: "Use this plan" }).click();
  await details.getByRole("checkbox", { name: /^Sitting 1 / }).check();
  await expect(details.getByRole("heading", { name: /^Your plan: 1 of \d+ sittings done$/ })).toBeVisible();
  await expect(details.getByRole("heading", { name: "19 h left" })).toBeVisible();
  await expect(details.getByRole("checkbox", { name: /^Sitting 1 / })).toBeChecked();
});

test("the details and Suggestions share one plan, and ticked sittings count as played", async ({ page }) => {
  await openSuggestions(page, [
    { id: "fresh", title: "Fresh", status: "Backlog", hoursToBeat: 3.5 },
    { id: "past", title: "Past Length", status: "Backlog", hoursToBeat: 2, playedMinutes: 300 },
  ]);
  await page.goto("/");
  const details = await openGame(page, "Fresh");
  await expect(details.getByText("4 sittings to finish")).toBeVisible();
  await details.getByRole("button", { name: "Use this plan" }).click();
  for (const n of [1, 2]) await details.getByRole("checkbox", { name: new RegExp(`^Sitting ${n} `) }).check();
  await details.getByRole("button", { name: "Start a new plan from today" }).click();
  await expect(details.getByText("Your plan: 2 of 4 sittings done")).toBeVisible();

  const past = await openGame(page, "Past Length");
  await expect(past.getByText("Past the usual length")).toBeVisible();
  await expect(past.getByRole("region", { name: "Finish plan" })).toHaveCount(0);

  await page.goto("/suggestions");
  await expect(page.getByRole("region", { name: "Finish plan" })).toContainText("Your plan: 2 of 4 sittings done");
});

test("the status changes from the details and moves the game to its shelf", async ({ page }) => {
  await openSamples(page);
  const details = await openGame(page, "Hades");
  await details.getByRole("combobox", { name: "Status" }).selectOption("Beaten");
  await expect(card(page, "Hades").getByText("Beaten")).toBeVisible();

  const shelves = page.getByRole("navigation", { name: "Shelves" });
  await shelves.getByRole("link", { name: "Beaten 2" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Beaten" })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(details).toHaveCount(0);
});

test("covers and list only render what is near the screen", async ({ page }) => {
  await seedLibrary(page, 3000);
  await expect(page.getByText("3,000 games")).toBeVisible();
  expect(await page.getByRole("article").count()).toBeLessThan(70);

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(card(page, "Test Game 2999")).toBeVisible();
  expect(await page.getByRole("article").count()).toBeLessThan(70);

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(page.getByRole("rowheader", { name: "Test Game 0000" })).toBeVisible();
  expect(await page.getByRole("row").count()).toBeLessThan(60);
});

test("an opened game stays in view beside the narrower grid", async ({ page }) => {
  await seedLibrary(page, 300);
  const title = "Test Game 0100";
  await scrollToGame(page, title);
  const details = await openGame(page, title);
  await expect(card(page, title)).toBeInViewport();
  await expect(details).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(card(page, title)).toBeInViewport();
  await expect(card(page, title).getByRole("button")).toBeFocused();
});

test("the letter rail jumps to a letter", async ({ page }) => {
  await seedLibrary(page, 300);
  const rail = page.getByRole("navigation", { name: "Jump to letter" });
  await expect(rail.getByRole("button", { name: "Z", exact: true })).toBeDisabled();
  await rail.getByRole("button", { name: "T", exact: true }).click();
  await expect(card(page, "Test Game 0010")).toBeInViewport();
  await expect(rail.getByRole("button", { name: "T", exact: true })).toHaveAttribute("aria-current", "true");
});

test("search, shelves and sorting work together", async ({ page }) => {
  await seedLibrary(page, 40);
  const search = page.getByRole("searchbox", { name: "Search games" });
  await search.fill("game 000");
  await expect(page.getByText("10 games")).toBeVisible();
  await page.getByRole("link", { name: "Beaten 20" }).click();
  await expect(page.getByText("5 games")).toBeVisible();

  await page.getByRole("button", { name: "List", exact: true }).click();
  const price = page.getByRole("columnheader", { name: "Price", exact: true });
  await price.getByRole("button").click();
  await price.getByRole("button").click();
  await expect(price).toHaveAttribute("aria-sort", "descending");
  await expect(page.getByRole("rowheader").first()).toHaveText("Test Game 0009");

  // The covers follow the order chosen in the list.
  await page.getByRole("button", { name: "Covers" }).click();
  await expect(page.getByRole("article").first()).toContainText("Test Game 0009");

  await search.fill("nothing like this");
  await expect(page.getByRole("heading", { name: "No games match" })).toBeVisible();
});

test("the filters narrow the library and can be cleared", async ({ page }) => {
  await seedLibrary(page, 40);
  await page.getByRole("button", { name: "Filters" }).click();
  await page.getByRole("spinbutton", { name: "Highest price", exact: true }).fill("5");
  await expect(page.getByText("5 games")).toBeVisible();
  await expect(page.getByRole("button", { name: "Filters (1)" })).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByText("40 games")).toBeVisible();
});

test("the time filter shows games that can be finished in one go", async ({ page }) => {
  await seedLibrary(page, 10);
  await page.getByRole("button", { name: "How long have you got?" }).click();
  await page.getByRole("button", { name: "3 h", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Nothing here fits 3 h" })).toBeVisible();

  await page.getByRole("button", { name: "Show games of any length" }).click();
  const details = await openGame(page, "Test Game 0002");
  await details.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("spinbutton", { name: "Hours to beat" }).fill("2.5");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "How long have you got?" }).click();
  await expect(page.getByRole("heading", { name: "Games you can finish in 3 h" })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(1);
  await page.getByRole("button", { name: "30 min", exact: true }).click();
  await expect(page.getByRole("article")).toHaveCount(0);
});

test("editing keeps an unknown price unknown and closes with the focus back", async ({ page }) => {
  await openSamples(page);
  const title = "Ori and the Will of the Wisps";
  const details = await openGame(page, title);
  const edit = details.getByRole("button", { name: "Edit" });
  await edit.click();
  const dialog = page.getByRole("dialog", { name: `Edit ${title}` });
  await expect(dialog.getByRole("spinbutton", { name: "Price you paid" })).toHaveValue("");
  await dialog.getByRole("combobox", { name: "Status" }).selectOption("Beaten");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`${title} saved.`)).toBeVisible();
  await expect(card(page, title).getByText("Beaten")).toBeVisible();
  await expect(details.getByText("You paid")).toHaveCount(0);

  await edit.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(edit).toBeFocused();
  await expect(details).toBeVisible();
});

test("a price is saved with the currency that was chosen", async ({ page }) => {
  await openSamples(page);
  const details = await openGame(page, "Hades");
  await details.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("combobox", { name: "Currency" }).selectOption("EUR");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(details.getByText("€24.99")).toBeVisible();
});

test("deleting asks first, and an empty library asks where the games are", async ({ page }) => {
  await openSamples(page);
  const remove = async (title: string, answer: "Cancel" | "Delete") => {
    await page.getByRole("button", { name: "Delete game" }).click();
    const question = page.getByRole("dialog", { name: `Delete ${title}?` });
    await question.getByRole("button", { name: answer }).click();
    await expect(question).toBeHidden();
  };

  await (await openGame(page, "Hades")).getByRole("button", { name: "Edit" }).click();
  await remove("Hades", "Cancel");
  await expect(page.getByRole("dialog", { name: "Edit Hades" })).toBeVisible();
  await remove("Hades", "Delete");
  await expect(card(page, "Hades")).toHaveCount(0);

  for (const other of ["Ori and the Will of the Wisps", "Celeste", "Outer Wilds"]) {
    await (await openGame(page, other)).getByRole("button", { name: "Edit" }).click();
    await remove(other, "Delete");
  }
  await expect(page.getByRole("heading", { name: "Where are your games now?" })).toBeVisible();
  await expect(page.getByRole("searchbox")).toHaveCount(0);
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
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Close details" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await expect(open).toBeFocused();
});

test("the theme can be switched and is remembered", async ({ page }) => {
  await page.goto("/");
  const toggle = page.getByRole("button", { name: "Dark theme" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(19, 20, 21)");
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
});

test("importing starts from the library and nothing there wipes it", async ({ page }) => {
  await openSamples(page);
  await expect(page.getByRole("button", { name: /clear profile/i })).toHaveCount(0);
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Import Library" })).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("a game fills the screen and the back button closes it", async ({ page }) => {
    await seedLibrary(page, 60);
    const title = "Test Game 0025";
    await scrollToGame(page, title);
    await card(page, title).getByRole("button").click();
    const screen = page.getByRole("dialog", { name: `${title} details` });
    await expect(screen.getByRole("combobox", { name: "Status" })).toBeVisible();
    const scrolled = await page.evaluate(() => window.scrollY);

    await page.goBack();
    await expect(screen).toBeHidden();
    await expect(card(page, title)).toBeInViewport();
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);

    await card(page, title).getByRole("button").click();
    await screen.getByRole("button", { name: "Back" }).click();
    await expect(screen).toBeHidden();
    await expect(page).toHaveURL(/\/$/);
  });

  test("shelves and the other pages are one or two taps away", async ({ page }) => {
    await openSamples(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.getByRole("link", { name: "Playing 1" }).click();
    await expect(page.getByRole("article")).toHaveCount(1);
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("dialog", { name: "More" }).getByRole("link", { name: "Settings" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /settings/i }).first()).toBeVisible();
  });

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
    // Scrolling stops on whole pixels, so a fraction of the last column can stay hidden.
    await expect(actions).toBeInViewport({ ratio: 0.99 });
    await page.getByRole("row", { name: /First Test Game/ }).getByRole("button", { name: "Remove manual" }).click();
    await expect(page.getByRole("row")).toHaveCount(2);
    expect(await page.evaluate(() => window.scrollX)).toBe(0);
  });
});
