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

test("a file keeps each row's currency and hours, and says what it leaves out", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Currency for new prices").selectOption("USD");
  await page.getByRole("button", { name: "Choose a file" }).click();
  await page.locator('input[type="file"][accept=".csv,.json"]').setInputFiles({
    name: "games.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      [
        "Title,Price Currency,Price,Hours played,Last played,Notes",
        'Half-Life,EUR,"19,99",11,2025-01-02,great',
        "Half-Life 2,try,299,,2025-01-02,",
        "Assassin's Creed,TL,30,2,2025-01-02,",
        "Ys VIII -Lacrimosa of DANA-,€,40,3,2025-01-02,",
        "Celeste,,20,1.5,2025-01-02,",
        ",,5,,,no title here",
      ].join("\n"),
    ),
  });
  // Each label also holds its options, so find the picker by the caption alone.
  const picker = (caption: string) =>
    page.locator("label").filter({ has: page.getByText(caption, { exact: true }).and(page.locator("span")) }).locator("select");
  await expect(picker("Hours played")).toHaveValue("Hours played");
  await expect(picker("Currency")).toHaveValue("Price Currency");
  await expect(page.getByText("Not imported: Last played, Notes")).toBeVisible();
  // One price has no currency, and the usual one is not assumed for it.
  await expect(page.getByLabel("Prices with no currency of their own are in")).toHaveValue("");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("1 row has no game title and will be left out.")).toBeVisible();
  await page.getByRole("button", { name: "Import rows" }).click();
  await page.getByRole("button", { name: "Close", exact: true }).first().click();
  await expect(page.getByText("Half-Life 2").first()).toBeVisible();

  const { identities, library } = await dumpStores(page);
  const rows = library.map((row) => [
    identities.find((identity) => identity.id === row.identityId)?.title,
    row.price,
    row.currencyCode ?? null,
    row.playtimeForeverMin ?? null,
  ]);
  expect(rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
    ["Assassin's Creed", 30, "TRY", 120],
    ["Celeste", 20, null, 90],
    ["Half-Life", 19.99, "EUR", 660],
    ["Half-Life 2", 299, "TRY", null],
    ["Ys VIII -Lacrimosa of DANA-", 40, "EUR", 180],
  ]);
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
