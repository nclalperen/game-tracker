import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";

type Paid = { price?: number; currencyCode?: string };

/** Fills the library with games named after their prices. */
async function openGames(page: Page, games: Record<string, Paid>, usualCurrency?: string) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Where are your games now?" })).toBeVisible();
  await page.evaluate(
    async ([games, usualCurrency]) => {
      const { db, setPriceCurrency } = await import(/* @vite-ignore */ "/src/db.ts" as string);
      if (usualCurrency) await setPriceCurrency(usualCurrency);
      await db.identities.bulkPut(Object.keys(games).map((title) => ({ id: title, title, platform: "PC" })));
      await db.library.bulkPut(
        Object.entries(games).map(([title, paid]) => ({ id: title, identityId: title, status: "Backlog", ...paid })),
      );
    },
    [games, usualCurrency] as const,
  );
  await page.reload();
}

const card = (page: Page, title: string) =>
  page.getByRole("article").filter({ has: page.getByRole("button", { name: title, exact: true }) });

const saved = async (page: Page, title: string) => {
  const row = (await dumpStores(page)).library.find((entry) => entry.id === title);
  return [row?.status, row?.price ?? null, row?.priceTRY ?? null, row?.currencyCode ?? null];
};

async function edit(page: Page, title: string, change: (dialog: ReturnType<Page["getByRole"]>) => Promise<unknown>) {
  await page.getByRole("button", { name: `Edit ${title}` }).click();
  const dialog = page.getByRole("dialog", { name: `Edit ${title}` });
  await change(dialog);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
}

test("a new price takes the currency for new prices, and another one can be chosen", async ({ page }) => {
  await openGames(page, { First: {}, Second: {} }, "EUR");
  await edit(page, "First", (dialog) => dialog.getByLabel("Price you paid").fill("15"));
  expect(await saved(page, "First")).toEqual(["Backlog", 15, 15, "EUR"]);
  await expect(card(page, "First").getByText("€15", { exact: true })).toBeVisible();

  await edit(page, "Second", async (dialog) => {
    await dialog.getByLabel("Price you paid").fill("20");
    await dialog.getByRole("combobox", { name: "Currency" }).selectOption("PLN");
  });
  expect(await saved(page, "Second")).toEqual(["Backlog", 20, 20, "PLN"]);
});

test("changing only the status adds no price and no currency", async ({ page }) => {
  await openGames(page, { "No price": {}, "No currency": { price: 42.5 }, Pounds: { price: 10, currencyCode: "GBP" } }, "EUR");
  for (const title of ["No price", "No currency", "Pounds"]) {
    await edit(page, title, (dialog) => dialog.getByRole("combobox", { name: "Status" }).selectOption("Playing"));
  }
  expect(await saved(page, "No price")).toEqual(["Playing", null, null, null]);
  expect(await saved(page, "No currency")).toEqual(["Playing", 42.5, 42.5, null]);
  expect(await saved(page, "Pounds")).toEqual(["Playing", 10, 10, "GBP"]);
});

test("prices show their own sign, on the card, in the table and in the details", async ({ page }) => {
  const shown = { Euro: "€15", Pound: "£10.50", Yen: "¥5,990", Lira: "₺299", Dollar: "$20", Unknown: "42.50 (no currency)" };
  await openGames(page, {
    Euro: { price: 15, currencyCode: "EUR" },
    Pound: { price: 10.5, currencyCode: "GBP" },
    Yen: { price: 5990, currencyCode: "JPY" },
    Lira: { price: 299, currencyCode: "TRY" },
    Dollar: { price: 20, currencyCode: "USD" },
    Unknown: { price: 42.5 },
  });
  for (const [title, price] of Object.entries(shown)) {
    await expect(card(page, title).getByText(price, { exact: true })).toBeVisible();
  }
  for (const title of ["Euro", "Unknown"] as const) {
    const open = card(page, title).getByRole("button", { name: title, exact: true });
    await open.click();
    await expect(card(page, title).locator("dd").getByText(shown[title], { exact: true })).toBeVisible();
    await open.click();
  }
  await page.getByRole("button", { name: "Show as table" }).click();
  for (const price of Object.values(shown)) {
    await expect(page.getByRole("cell", { name: price, exact: true })).toBeVisible();
  }
});
