import { expect, test, type Page } from "@playwright/test";
import { comparable, dumpStores, fillEveryStore, useDownloads } from "./data-helpers";

test.beforeEach(({ page }) => useDownloads(page));

async function openDeleteDialog(page: Page) {
  await page.goto("/settings#keys");
  await expect(page.getByRole("heading", { name: "Backup" })).toBeVisible();
  await fillEveryStore(page);
  await page.getByRole("button", { name: "Delete everything" }).click();
  return page.getByRole("dialog");
}

test("clearing removes every row from every table, and saved preferences", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
  const names = await fillEveryStore(page);
  await page.evaluate(() => localStorage.setItem("steam_cc", "tr"));

  const before = await dumpStores(page);
  for (const name of names) {
    expect(before[name].length, `${name} should start with a row`).toBeGreaterThan(0);
  }

  await page.evaluate(async () => {
    const { clearAllData } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await clearAllData();
  });

  const after = await dumpStores(page);
  const leftovers = Object.keys(after).filter((name) => after[name].length > 0);
  expect(leftovers).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("steam_cc"))).toBeNull();
});

test("Delete everything needs a backup or the typed word, and leaves nothing behind", async ({ page }) => {
  const dialog = await openDeleteDialog(page);
  const confirm = dialog.getByRole("button", { name: "Delete everything" });
  const box = await dialog.boundingBox();
  const height = page.viewportSize()!.height;
  expect(Math.abs(box!.y + box!.height / 2 - height / 2)).toBeLessThan(3);
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(/type DELETE/).fill("dele");
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(/type DELETE/).fill("delete");
  await confirm.click();

  await expect(page.getByRole("dialog", { name: "Everything was deleted" })).toBeVisible();
  // The choice has to be made with a button, so Escape does nothing here.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Start fresh" }).click();
  await expect(page.getByRole("heading", { name: "Where are your games now?" })).toBeVisible();

  // Startup adds default settings and members, so look for the old rows.
  const stores = await dumpStores(page);
  expect(Object.values(stores).flat().filter((row) => "probe" in row)).toEqual([]);
  const refilled = ["members", "settings"];
  expect(Object.keys(stores).filter((name) => !refilled.includes(name) && stores[name].length > 0)).toEqual([]);
});

test("saving a backup in the dialog also unlocks it, and undo brings everything back but the keys", async ({ page }) => {
  const dialog = await openDeleteDialog(page);
  const before = comparable(await dumpStores(page));
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Save a backup" }).click();
  await download;
  await expect(dialog.getByText("Backup file created")).toBeVisible();
  await dialog.getByRole("button", { name: "Delete everything" }).click();
  await expect(page.getByRole("dialog", { name: "Everything was deleted" })).toBeVisible();
  expect((await dumpStores(page)).library).toEqual([]);

  const reloaded = page.waitForEvent("load");
  await page.getByRole("button", { name: "Undo" }).click();
  await reloaded;
  await expect(page.getByRole("heading", { name: "Backup" })).toBeVisible();

  const after = comparable(await dumpStores(page));
  const settings = after.settings.filter((row) => row.key !== "backup.lastAtISO");
  expect({ ...after, settings }).toEqual({ ...before, apiKeys: [] });
});

test("Clear downloads keeps everything the user entered", async ({ page }) => {
  await page.goto("/settings#keys");
  await expect(page.getByRole("heading", { name: "Backup" })).toBeVisible();
  await fillEveryStore(page);
  const before = comparable(await dumpStores(page));
  await page.getByRole("button", { name: "Clear downloads" }).click();
  await expect(page.getByText("Your library is unchanged.")).toBeVisible();

  const after = comparable(await dumpStores(page));
  const cleared = Object.keys(before).filter((name) => before[name].length > 0 && after[name].length === 0);
  expect(cleared.sort()).toEqual([
    "rawgGames",
    "rawgLists",
    "steamApps",
    "steamNews",
    "steamPlayerCounts",
    "steamPrices",
    "steamSchemas",
  ]);
  for (const name of Object.keys(before).filter((name) => !cleared.includes(name))) {
    expect(after[name], name).toEqual(before[name]);
  }
});
