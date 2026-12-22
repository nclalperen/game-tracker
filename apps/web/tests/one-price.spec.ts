import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";
import { openEmptyApp, putRows, type Rows } from "./suggestions-library";

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();

const amounts = (initial: number, final: number, days: number) => ({
  currency: "USD", initial, final, discountPercent: Math.round(100 - (final / initial) * 100), lastFetchedISO: at(-days),
});
const wish = (appid: number, title: string, initial: number, final: number, days: number, more: object = {}) => ({
  appid, title: `Zzyx ${title}`, source: "user", platform: null, notes: null, priority: null, addedAtISO: at(-90), saleEndISO: null,
  ...amounts(initial, final, days), ...more,
});
const identity = (appid: number, title: string) => ({
  id: `g${appid}`, title: `Zzyx ${title}`, platform: "PC", appid, rawgId: 100 + appid, ttbMedianMainH: 10,
});
/** A copy without a price, so "Cost per hour" comes from the Steam price. */
const owned = (appid: number) => ({ id: `g${appid}`, identityId: `g${appid}`, memberId: "everyone", status: "Owned" });

/** The list Explore shows, as if RAWG had just answered. */
const explore = (...games: [number, string][]) => ({
  key: "trending:1", page: 1, fetchedAtISO: at(0),
  items: games.map(([appid, title]) => ({
    id: 100 + appid, slug: `z${appid}`, title: `Zzyx ${title}`, genres: [], platforms: ["PC"],
    stores: [{ id: 1, name: "Steam", url: `https://store.steampowered.com/app/${appid}/` }],
  })),
});

/** Stands in for the desktop side. Steam answers this price, or can't be reached. */
async function mockSteam(page: Page, answer: { initial: number; final: number } | null) {
  await page.addInitScript((answer) => {
    const asked: string[] = [];
    Object.assign(window, {
      __asked: asked,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: { appid: number; fresh?: boolean }) => {
          if (command.startsWith("plugin:")) return null;
          if (command !== "steam_get_price") throw `${command} is not mocked`;
          asked.push(`${args.appid}${args.fresh ? " fresh" : ""}`);
          if (!answer) throw "error sending request";
          const { initial, final } = answer;
          return { appid: args.appid, currency: "USD", initial, final_: final, discount_percent: 100 - (final / initial) * 100 };
        },
      },
    });
  }, answer);
}
const asked = (page: Page) => page.evaluate(() => (window as unknown as { __asked: string[] }).__asked);

async function start(page: Page, rows: Rows) {
  await page.route("https://api.rawg.io/**", (route) => route.fulfill({ json: { results: [] } }));
  await openEmptyApp(page);
  await putRows(page, rows);
}

const card = (page: Page, title: string) => page.getByRole("article").filter({ hasText: `Zzyx ${title}` });

/** Price, discount, last synced and sale end in the Wishlist. */
async function onWishlist(page: Page, title: string) {
  const cells = page.getByRole("row").filter({ hasText: `Zzyx ${title}` }).getByRole("cell");
  await expect(cells.first()).toBeVisible();
  const texts = await cells.allInnerTexts();
  return [texts[2], texts[3], texts[5], texts[6]].map((text) => text.trim());
}
const dateOf = (page: Page, iso: string) => page.evaluate((iso) => new Date(iso).toLocaleDateString(), iso);

const inExplore = (page: Page) => page.url().endsWith("/explore");

/** The Library opens the details with a button on the title, Explore with a press anywhere on the card. */
const press = (page: Page, title: string) => {
  const name = `Zzyx ${title}`;
  const game = card(page, title);
  return (inExplore(page) ? game.getByText(name, { exact: true }) : game.getByRole("button", { name, exact: true })).click();
};

/** Opens the details, checks what they say about the Steam price, and closes them. */
async function expectDetails(page: Page, title: string, price: string | null, discount: string | null, perHour: string) {
  await press(page, title);
  const main = page.getByRole("main");
  await expect(main.getByText("Library snapshot")).toBeVisible();
  const fact = (label: string) => main.locator("dl > div").filter({ hasText: label }).locator("dd");
  await expect(fact("Steam price now")).toHaveText(price ? [price] : []);
  // Only the details in Explore have the line with the discount.
  await expect(main.getByText(/^On Steam /)).toHaveText(price && inExplore(page) ? [`On Steam ${price}${discount ?? ""}`] : []);
  await expect(fact("Cost per hour")).toHaveText(perHour);
  await press(page, title);
  await expect(main.getByText("Library snapshot")).toHaveCount(0);
}

for (const version of ["browser version", "desktop app without an answer from Steam"]) {
  test(`the details show the price of the Wishlist, ${version}`, async ({ page }) => {
    if (version !== "browser version") await mockSteam(page, null);
    const games: [number, string][] = [[1, "Ended"], [2, "Synced today"], [3, "Running"]];
    await start(page, {
      identities: games.map(([appid, title]) => identity(appid, title)),
      library: games.map(([appid]) => owned(appid)),
      steamPrices: [
        { appid: 1, ...amounts(2000, 400, 2) },
        { appid: 2, ...amounts(2000, 2000, 45) },
        { appid: 3, ...amounts(2000, 800, 1) },
      ],
      wishlists: [
        wish(1, "Ended", 2000, 400, 2, { saleEndISO: at(-1) }),
        wish(2, "Synced today", 2000, 500, 0),
        wish(3, "Running", 2000, 800, 1, { saleEndISO: at(5) }),
      ],
      rawgLists: [explore(...games)],
    });
    await page.goto("/wishlist");
    expect(await onWishlist(page, "Ended")).toEqual(["-", "—", "-", "-"]);
    expect(await onWishlist(page, "Synced today")).toEqual(["$5", "-75%", await dateOf(page, at(0)), "-"]);
    expect(await onWishlist(page, "Running")).toEqual(["$8", "-60%", await dateOf(page, at(-1)), "5d"]);
    for (const path of ["/", "/explore"]) {
      await page.goto(path);
      await expectDetails(page, "Ended", null, null, "—");
      await expectDetails(page, "Synced today", "$5", "-75%", "$0.50");
      await expectDetails(page, "Running", "$8", "-60%", "$0.80");
    }
  });
}

test("details opened after a sale ended ask Steam again, also when the saved price is 2 days old", async ({ page }) => {
  await mockSteam(page, { initial: 2000, final: 2000 });
  await start(page, {
    identities: [identity(1, "Ended")],
    library: [owned(1)],
    steamPrices: [{ appid: 1, ...amounts(2000, 400, 2) }],
    wishlists: [wish(1, "Ended", 2000, 400, 2, { saleEndISO: at(-1) })],
  });
  await page.goto("/");
  await expectDetails(page, "Ended", "$20", null, "$2");
  expect(new Set(await asked(page))).toEqual(new Set(["1 fresh"]));
  expect((await dumpStores(page)).steamPrices).toMatchObject([{ appid: 1, final: 2000, discountPercent: 0 }]);
  await page.goto("/wishlist");
  expect(await onWishlist(page, "Ended")).toEqual(["$20", "-0%", await dateOf(page, at(0)), "-"]);
});

// Details are only remembered once RAWG has answered, so these two have a made-up key.
const RAWG_KEY = [{ name: "rawg", value: "0123456789abcdef0123456789abcdef" }];

/** Opens the details, and waits until they are remembered: then opening them again doesn't ask RAWG. */
async function openAndRemember(page: Page, title: string, price: string, discount: string | null, perHour: string) {
  let rawgAsked = 0;
  page.on("request", (request) => void (request.url().includes("api.rawg.io") && rawgAsked++));
  await expect(async () => {
    const before = rawgAsked;
    await expectDetails(page, title, price, discount, perHour);
    await page.waitForTimeout(4000);
    expect(rawgAsked).toBe(before);
  }).toPass();
}

const goTo = (page: Page, link: string) => page.getByRole("link", { name: link, exact: true }).first().click();

test("remembered details show the new price after Update Steam prices", async ({ page }) => {
  await mockSteam(page, { initial: 2000, final: 500 });
  await start(page, {
    apiKeys: RAWG_KEY,
    identities: [identity(1, "Updated")],
    library: [{ ...owned(1), price: 9, currencyCode: "EUR" }],
    steamPrices: [{ appid: 1, ...amounts(2000, 2000, 1) }],
  });
  await page.reload();
  await openAndRemember(page, "Updated", "$20", null, "€0.90");
  await goTo(page, "Settings");
  await goTo(page, "Game info sources");
  await page.getByRole("button", { name: "Update Steam prices" }).click();
  await expect(page.getByText("Finished. Updated prices for 1 game.")).toBeVisible();
  await goTo(page, "Library");
  await expectDetails(page, "Updated", "$5", "-75%", "€0.90");
  expect((await dumpStores(page)).library).toMatchObject([{ price: 9, currencyCode: "EUR" }]);
});

test("remembered details ask Steam again when the sale has ended in between", async ({ page }) => {
  await mockSteam(page, { initial: 2000, final: 2000 });
  await start(page, {
    apiKeys: RAWG_KEY,
    identities: [identity(1, "Ending")],
    library: [owned(1)],
    steamPrices: [{ appid: 1, ...amounts(2000, 400, 1) }],
    wishlists: [wish(1, "Ending", 2000, 400, 1, { id: 1, saleEndISO: at(5) })],
  });
  await page.reload();
  await openAndRemember(page, "Ending", "$4", "-80%", "$0.40");
  expect(await asked(page)).toEqual([]);
  await putRows(page, { wishlists: [wish(1, "Ending", 2000, 400, 1, { id: 1, saleEndISO: at(0) })] });
  await expectDetails(page, "Ending", "$20", null, "$2");
  expect(await asked(page)).toContain("1 fresh");
});

test("open details follow the saved price", async ({ page }) => {
  await start(page, { identities: [identity(1, "Open")], library: [owned(1)], steamPrices: [{ appid: 1, ...amounts(2000, 2000, 1) }] });
  await page.reload();
  await press(page, "Open");
  const now = card(page, "Open").locator("dl > div").filter({ hasText: "Steam price now" });
  await expect(now).toContainText("$20");
  await page.evaluate(async (row) => {
    const { db, notifyWishlistChanged } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.steamPrices.put(row);
    notifyWishlistChanged();
  }, { appid: 1, ...amounts(2000, 500, 0) });
  await expect(now).toContainText("$5");
});

test("a leftover price of a deleted game shows nowhere, also after Wishlist in Explore", async ({ page }) => {
  const leftover = { appid: 1, ...amounts(2000, 500, 45) };
  await start(page, {
    identities: [identity(1, "Gone")],
    library: [owned(1)],
    steamPrices: [leftover],
    rawgLists: [explore([1, "Gone"])],
  });
  await page.reload();
  await expectDetails(page, "Gone", "$5", "-75%", "$0.50");
  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Edit Zzyx Gone" }).click();
  await page.getByRole("button", { name: "Delete game" }).click();
  await expect(card(page, "Gone")).toHaveCount(0);

  await page.goto("/deals");
  await expect(page.getByText(/No deals yet/)).toBeVisible();
  await page.goto("/explore");
  // Whether the game itself is still known decides whether Explore opens details for it.
  if (!(await dumpStores(page)).identities.length) {
    await putRows(page, { identities: [identity(1, "Gone")] });
    await page.reload();
  }
  await expectDetails(page, "Gone", null, null, "—");

  await card(page, "Gone").getByRole("button", { name: "Wishlist", exact: true }).click();
  await expect(card(page, "Gone").getByRole("button", { name: "Wishlisted" })).toBeVisible();
  await expectDetails(page, "Gone", null, null, "—");
  await page.goto("/wishlist");
  expect(await onWishlist(page, "Gone")).toEqual(["-", "—", "-", "-"]);
  await page.goto("/deals");
  await expect(card(page, "Gone")).toBeVisible();
  await expect(page.getByText(/\$5|-75%/)).toHaveCount(0);
  expect((await dumpStores(page)).steamPrices).toEqual([leftover]);
});

test("an old price counts again only for a wish from before it", async ({ page }) => {
  await start(page, {
    steamPrices: [1, 2, 3].map((appid) => ({ appid, ...amounts(2000, 500, 45) })),
    wishlists: [at(-90), at(-10), null].map((addedAtISO, index) => ({
      ...wish(index + 1, ["Before", "Later", "Undated"][index], 0, 0, 0),
      currency: null, initial: null, final: null, discountPercent: null, addedAtISO,
    })),
  });
  await page.goto("/wishlist");
  expect(await onWishlist(page, "Before")).toEqual(["$5", "-75%", await dateOf(page, at(-45)), "-"]);
  expect(await onWishlist(page, "Later")).toEqual(["-", "—", "-", "-"]);
  expect(await onWishlist(page, "Undated")).toEqual(["-", "—", "-", "-"]);
});

test("a wish taken off and put back in Deals is the same entry, and its ended sale stays gone", async ({ page }) => {
  const notes = { notes: "for the holidays", priority: 3, platform: "PC" };
  const end = new Date(Date.now() + 12_000).toISOString();
  await start(page, {
    // Saved by a look-up that doesn't know when the sale ends.
    steamPrices: [{ appid: 1, ...amounts(2000, 400, 2) }],
    wishlists: [
      wish(1, "Ending", 2000, 400, 2, { id: 1, saleEndISO: end, ...notes }),
      wish(2, "Running", 2000, 800, 1, { id: 2, saleEndISO: at(5), ...notes }),
    ],
  });
  const before = (await dumpStores(page)).wishlists;
  await page.goto("/deals");
  const toggle = async (title: string, from: string, to: string) => {
    await card(page, title).getByRole("button", { name: from, exact: true }).click();
    await expect(card(page, title).getByRole("button", { name: to, exact: true })).toBeEnabled();
  };
  await expect(card(page, "Ending")).toContainText("$4");
  await expect(card(page, "Ending")).toContainText("-80%");
  await toggle("Running", "Wishlisted", "Wishlist");
  await toggle("Running", "Wishlist", "Wishlisted");
  await expect(card(page, "Running")).toContainText("$8");
  await expect(card(page, "Running")).toContainText("-60%");
  expect((await dumpStores(page)).wishlists).toEqual(before);

  await page.waitForTimeout(Math.max(0, Date.parse(end) - Date.now() + 200));
  const gone = async () => {
    await expect(card(page, "Ending")).toBeVisible();
    await expect(card(page, "Ending")).not.toContainText(/\$4|%/);
  };
  await toggle("Ending", "Wishlisted", "Wishlist");
  await gone();
  await page.getByRole("button", { name: "Refresh deals" }).click();
  await gone();
  await toggle("Ending", "Wishlist", "Wishlisted");
  await gone();
  expect((await dumpStores(page)).wishlists).toEqual(before);
  await page.reload();
  await gone();
  await page.goto("/wishlist");
  expect(await onWishlist(page, "Ending")).toEqual(["-", "—", "-", "-"]);
  expect(await onWishlist(page, "Running")).toEqual(["$8", "-60%", await dateOf(page, at(-1)), "5d"]);
});
