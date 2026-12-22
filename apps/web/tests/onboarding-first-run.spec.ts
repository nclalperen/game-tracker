import { expect, test } from "@playwright/test";
import { dumpStores } from "./data-helpers";

test("a new library asks where the games are, and holds no made-up data", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Where are your games now?" })).toBeVisible();
  const stores = await dumpStores(page);
  expect(stores.library).toEqual([]);
  expect(stores.members.map((member) => member.name).sort()).toEqual(["Everyone", "You"]);
});

test("sample games are opt-in, show without a reload, and can be removed", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Look around with sample games" }).click();
  await expect(page.getByText("Hades").first()).toBeVisible();
  await expect(page.getByText("Outer Wilds").first()).toBeVisible();
  await expect(page.getByText("You are looking at sample games.")).toBeVisible();

  await page.getByRole("button", { name: "Remove sample games" }).click();
  await expect(page.getByRole("heading", { name: "Where are your games now?" })).toBeVisible();
  const stores = await dumpStores(page);
  expect(stores.library).toEqual([]);
  expect(stores.identities).toEqual([]);
});

test("removing samples keeps a game the user has added to", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Look around with sample games" }).click();
  await expect(page.getByText("You are looking at sample games.")).toBeVisible();
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.library.add({ id: "mine", identityId: "sample-hades", status: "Owned" });
  });
  await page.getByRole("button", { name: "Remove sample games" }).click();
  await expect(page.getByText("You are looking at sample games.")).toHaveCount(0);
  const stores = await dumpStores(page);
  expect(stores.library).toMatchObject([{ id: "mine" }]);
  expect(stores.identities).toMatchObject([{ id: "sample-hades" }]);
});

test("a spreadsheet can be imported from the start panel in the chosen currency", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Currency for new prices").selectOption("PLN");
  await page.getByRole("button", { name: "Choose a file" }).click();
  await page.locator('input[type="file"][accept=".csv,.json"]').setInputFiles({
    name: "games.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Title,Platform,Price\nTunic,PC,89.99\nCeleste,Switch,\n"),
  });
  await expect(page.getByLabel("Prices in this file are in")).toHaveValue("PLN");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Import rows" }).click();
  await page.getByRole("button", { name: "Close", exact: true }).first().click();

  await expect(page.getByText("Tunic").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Where are your games now?" })).toHaveCount(0);
  const { library } = await dumpStores(page);
  const priced = library.filter((row) => row.price != null);
  expect(priced).toMatchObject([{ price: 89.99, priceTRY: 89.99, currencyCode: "PLN" }]);
  expect(library.find((row) => row.price == null)?.currencyCode).toBeUndefined();
});

test("a file with several currencies is not given one", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Currency for new prices").selectOption("USD");
  await page.getByRole("button", { name: "Choose a file" }).click();
  await page.locator('input[type="file"][accept=".csv,.json"]').setInputFiles({
    name: "games.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("title,price,currencyCode\nTunic,30,EUR\nCeleste,20,usd\n"),
  });
  await expect(page.getByText("This file mixes EUR, USD.")).toBeVisible();
  await expect(page.getByLabel("Prices in this file are in")).toHaveValue("");
});

test("prices without a currency are flagged and can be set together", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Where are your games now?" })).toBeVisible();
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.library.bulkAdd([
      { id: "a", identityId: "i", status: "Owned", price: 5 },
      { id: "b", identityId: "i", status: "Owned", price: 6, currencyCode: "EUR" },
      { id: "c", identityId: "i", status: "Owned" },
    ]);
  });
  await page.goto("/settings#keys");
  const notice = page.getByRole("group", { name: "1 saved price has no currency" });
  await notice.getByLabel("They were in").selectOption("TRY");
  await notice.getByRole("button", { name: "Set for 1 price" }).click();
  await expect(page.getByText(/^Set .*TRY.* for 1 price\.$/)).toBeVisible();
  await expect(notice).toHaveCount(0);

  const { library } = await dumpStores(page);
  expect(library.map((row) => row.currencyCode ?? null)).toEqual(["TRY", "EUR", null]);
});
