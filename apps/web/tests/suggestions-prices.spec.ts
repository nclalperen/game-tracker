import { test, expect, type Page } from "@playwright/test";
import { openSuggestions, putRows, type Game } from "./suggestions-library";

/** The old lira field holds another number here, so a test fails if anything still reads it. */
const GAMES: Game[] = [
  { id: "euro", title: "Euro Game", status: "Backlog", hoursToBeat: 10, price: 15, priceTRY: 999, currencyCode: "EUR" },
  { id: "lira", title: "Lira Game", status: "Backlog", hoursToBeat: 10, price: 299, priceTRY: 999, currencyCode: "TRY" },
  { id: "unknown", title: "Unknown Currency", status: "Backlog", hoursToBeat: 10, price: 42.5, priceTRY: 999 },
  { id: "none", title: "No Price", status: "Backlog", hoursToBeat: 10 },
];

const EXPECTED = {
  euro: [15, "EUR"],
  lira: [299, "TRY"],
  unknown: [42.5, null],
  none: [null, null],
};

/** Opens Suggestions as in the desktop app, keeping what is exported and what the AI is sent. */
async function openDesktop(page: Page, games: Game[]) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__exported = {};
    w.__sent = [];
    w.__TAURI_INTERNALS__ = {
      transformCallback: () => 0,
      invoke: async (command: string, args: any) => {
        if (command === "ally_write_export") {
          w.__exported[args.filename] = JSON.parse(args.contents);
          return args.contents.length;
        }
        if (command === "ally_chat_cmd") {
          w.__sent.push(JSON.parse(args.message));
          return "no";
        }
        return null;
      },
    };
  });
  await openSuggestions(page, games);
}

async function ask(page: Page, about: string) {
  await page.getByText("Ask an AI about your games").click();
  await page.getByLabel("About").selectOption({ label: about });
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const answers = page.getByRole("list", { name: "Answer" }).getByRole("listitem");
  await expect(answers.first()).toBeVisible();
  return answers;
}

const pricesById = (rows: any[], id: string) =>
  Object.fromEntries(rows.map((row) => [row[id], [row.price, row.currencyCode]]));

test("the AI is sent each price with its own currency, and none when it is unknown", async ({ page }) => {
  await openDesktop(page, GAMES);
  await ask(page, "What to play");
  const sent = await page.evaluate(() => (window as any).__sent[0].candidates);
  expect(pricesById(sent, "id")).toEqual(EXPECTED);
});

test("the AI export holds each price with its own currency, and none when it is unknown", async ({ page }) => {
  await openDesktop(page, GAMES);
  const library = await page.evaluate(async () => {
    const { exportLibrary } = await import(/* @vite-ignore */ "/src/ally/export.ts" as string);
    await exportLibrary();
    return (window as any).__exported["library.json"];
  });
  expect(pricesById(library.libraryItems, "id")).toEqual(EXPECTED);
  const byIdentity = Object.fromEntries(Object.entries(EXPECTED).map(([id, price]) => [`id-${id}`, price]));
  expect(pricesById(library.identities, "identityId")).toEqual(byIdentity);
});

test("deals are ranked within their own currency, and an unknown one is not guessed", async ({ page }) => {
  await openDesktop(page, GAMES);
  const now = new Date().toISOString();
  // [title, currency, price in cents, hours]
  const deals = [
    ["Dear dollar", "USD", 6000, 4],
    ["Cheap dollar", "USD", 500, 50],
    ["Dear lira", "TRY", 60000, 4],
    ["Cheap lira", "TRY", 100000, 50],
    ["No currency", null, 1000, 50],
  ] as const;
  await putRows(page, {
    identities: deals.map(([title, , , hours], n) => ({
      id: `deal-${n}`,
      title,
      platform: "PC",
      appid: 990001 + n,
      ttbMedianMainH: hours,
    })),
    wishlists: deals.map(([title, currency, final], n) => ({
      appid: 990001 + n,
      title,
      currency,
      final,
      initial: final * 2,
      discountPercent: 50,
      source: "user",
      addedAtISO: now,
      lastFetchedISO: now,
    })),
  });

  const answers = await ask(page, "Deals on my wishlist");
  await expect(answers).toHaveCount(5);
  const texts = await answers.allInnerTexts();
  const place = (title: string) => texts.findIndex((text) => text.includes(title));
  // 20 lira an hour is cheap for lira, although 20 is a bigger number than the 15 dollars it beats.
  expect(place("Cheap lira")).toBeLessThan(place("Dear dollar"));
  expect(place("Cheap dollar")).toBeLessThan(place("Dear dollar"));
  expect(place("Cheap lira")).toBeLessThan(place("Dear lira"));
  await expect(answers.filter({ hasText: "Cheap lira" })).toContainText("₺20 per hour of play");
  await expect(answers.filter({ hasText: "Dear dollar" })).toContainText("$15 per hour of play");
  await expect(answers.filter({ hasText: "No currency" })).toContainText("0.20 (no currency) per hour of play");
});

test("a Steam price without a currency does not borrow the one from the wishlist", async ({ page }) => {
  await openDesktop(page, GAMES);
  const deal = await page.evaluate(async () => {
    const { toDealView } = await import(/* @vite-ignore */ "/src/deals/derive.ts" as string);
    const steam = { appid: 990001, initial: 2000, final: 1000, discountPercent: 50 };
    const wishlist = { appid: 990001, title: "Mixed", currency: "TRY", initial: 60000, final: 30000 };
    const view = (price: object | null) => {
      const { priceFinal, priceInitial, currency } = toDealView(null, null, price, wishlist);
      return [priceFinal, priceInitial, currency];
    };
    return { steam: view(steam), wishlistOnly: view(null) };
  });
  expect(deal).toEqual({ steam: [1000, 2000, null], wishlistOnly: [30000, 60000, "TRY"] });
});
