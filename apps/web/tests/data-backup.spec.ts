import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { comparable, dumpStores, fillEveryStore, useDownloads } from "./data-helpers";

test.beforeEach(({ page }) => useDownloads(page));

async function openSettings(page: Page) {
  await page.goto("/settings#keys");
  await expect(page.getByRole("button", { name: "Save a backup" })).toBeVisible();
}

async function exportBackup(page: Page): Promise<string> {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save a backup" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^game-tracker-backup-.*\.json$/);
  return readFile(await file.path(), "utf8");
}

async function chooseBackup(page: Page, content: string) {
  await page.getByLabel("Backup file").setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(content),
  });
}

async function restore(page: Page, content: string) {
  await chooseBackup(page, content);
  const reloaded = page.waitForEvent("load");
  await page.getByRole("dialog").getByRole("button", { name: /restore$/i }).click();
  await reloaded;
  await expect(page.getByRole("status").filter({ hasText: "Backup restored" })).toBeVisible();
}

test("export, clear everything and restore brings back the whole library", async ({ page }) => {
  await openSettings(page);
  const names = await fillEveryStore(page);
  await page.evaluate(() => localStorage.setItem("covers_enabled", "0"));
  const before = comparable(await dumpStores(page));

  const file = await exportBackup(page);
  // Every table is in the file except the keys, which must never leave the device.
  expect(Object.keys(JSON.parse(file).tables).sort()).toEqual(names.filter((name) => name !== "apiKeys").sort());
  expect(file).not.toContain("secret-probe-key");

  await page.getByRole("button", { name: "Delete everything" }).click();
  await page.getByLabel(/type DELETE/).fill("DELETE");
  await page.getByRole("dialog").getByRole("button", { name: "Delete everything" }).click();
  await page.getByRole("button", { name: "Start fresh" }).click();
  await expect(page.getByRole("heading", { name: "Where are your games now?" })).toBeVisible();
  expect((await dumpStores(page)).library).toEqual([]);

  await openSettings(page);
  await restore(page, file);

  expect(comparable(await dumpStores(page))).toEqual({ ...before, apiKeys: [] });
  expect(await page.evaluate(() => localStorage.getItem("covers_enabled"))).toBe("0");
  await page.goto("/");
  await expect(page.getByText("Probe Quest").first()).toBeVisible();
});

test("a backup restores onto a device that has never run the app", async ({ page, browser }) => {
  await openSettings(page);
  await fillEveryStore(page);
  const before = comparable(await dumpStores(page));
  const file = await exportBackup(page);

  const otherDevice = await browser.newContext();
  const other = await otherDevice.newPage();
  await openSettings(other);
  await restore(other, file);
  expect(comparable(await dumpStores(other))).toEqual({ ...before, apiKeys: [] });
  await otherDevice.close();
});

test("a restore that fails part way changes nothing", async ({ page }) => {
  await openSettings(page);
  await fillEveryStore(page);
  const backup = JSON.parse(await exportBackup(page));
  const before = comparable(await dumpStores(page));

  backup.tables.sessions.push({ note: "this row has no id, so it can't be stored" });
  await chooseBackup(page, JSON.stringify(backup));
  await page.getByRole("button", { name: "Replace and restore" }).click();

  await expect(page.getByRole("alert")).toContainText("your current data was left as it was");
  expect(comparable(await dumpStores(page))).toEqual(before);
});

test("files that can't be restored are refused with a reason", async ({ page }) => {
  await openSettings(page);
  const backup = JSON.parse(await exportBackup(page));
  const cases: [string, RegExp][] = [
    ['{"format":"game-tracker-backup","tab', /can't be read/],
    ['[{"title":"Hades"}]', /isn't a Game Tracker backup/],
    [JSON.stringify({ ...backup, schemaVersion: backup.schemaVersion + 1 }), /newer version/],
    [JSON.stringify({ ...backup, tables: { ...backup.tables, library: "oops" } }), /damaged/],
    [JSON.stringify({ ...backup, tables: { ...backup.tables, mystery: [] } }), /mystery/],
  ];
  for (const [content, reason] of cases) {
    await chooseBackup(page, content);
    await expect(page.getByRole("alert")).toContainText(reason);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});

test("an export from an older version replaces only what it holds", async ({ page }) => {
  await openSettings(page);
  await fillEveryStore(page);
  const before = comparable(await dumpStores(page));

  const legacy = {
    identities: [{ id: "old", title: "Old Friend", platform: "PC" }],
    library: [{ id: "old", identityId: "old", status: "Beaten" }],
    accounts: [],
    members: [{ id: "you", name: "You" }],
  };
  await restore(page, JSON.stringify(legacy));

  const after = comparable(await dumpStores(page));
  expect(after).toEqual({ ...before, ...legacy });
});

test("a backup from before v16 gets the new price field", async ({ page }) => {
  await openSettings(page);
  const backup = JSON.parse(await exportBackup(page));
  backup.schemaVersion = 15;
  backup.tables.identities = [{ id: "a", title: "Old Friend", platform: "PC" }];
  backup.tables.library = [{ id: "l", identityId: "a", status: "Owned", priceTRY: 75 }];
  await restore(page, JSON.stringify(backup));
  expect((await dumpStores(page)).library).toEqual([
    { id: "l", identityId: "a", status: "Owned", price: 75, priceTRY: 75 },
  ]);
});

test("a file from the save dialog is read back before it counts as saved", async ({ page }) => {
  await page.addInitScript(() => {
    // Stand in for the save dialog with a real file in the browser's private storage.
    Object.assign(window, {
      showSaveFilePicker: async () =>
        (await navigator.storage.getDirectory()).getFileHandle("picked.json", { create: true }),
    });
  });
  await openSettings(page);
  await expect(page.getByText("Never backed up.")).toBeVisible();
  await page.getByRole("button", { name: "Save a backup" }).click();
  await expect(page.getByText("Saved and checked: picked.json.")).toBeVisible();
  await expect(page.getByText(/Last backup:/)).toBeVisible();
});

test("a blocked save dialog falls back to a normal download", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      showSaveFilePicker: () => Promise.reject(new DOMException("blocked", "SecurityError")),
    });
  });
  await page.goto("/settings#keys");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save a backup" }).click();
  expect((await download).suggestedFilename()).toMatch(/^game-tracker-backup-.*\.json$/);
});

test("closing the save dialog is not an error and does not count as a backup", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      showSaveFilePicker: () => Promise.reject(new DOMException("closed", "AbortError")),
    });
  });
  await openSettings(page);
  await page.getByRole("button", { name: "Save a backup" }).click();
  await expect(page.getByRole("button", { name: "Save a backup" })).toBeEnabled();
  await expect(page.getByText("Never backed up.")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

for (const [name, sentence] of [
  ["NotAllowedError", "The backup was not saved, because writing there isn't allowed. Pick another folder."],
  ["QuotaExceededError", "The backup was not saved, because the disk is full. Free some space, or pick another disk."],
  ["InvalidStateError", "The backup could not be saved there. Try again, or pick another folder."],
]) {
  test(`a write that fails with ${name} is told in one sentence and is not a backup`, async ({ page }) => {
    await page.addInitScript((errorName) => {
      Object.assign(window, {
        showSaveFilePicker: async () => ({
          name: "picked.json",
          createWritable: () => Promise.reject(new DOMException("raw browser text", errorName)),
        }),
      });
    }, name);
    await openSettings(page);
    await page.getByRole("button", { name: "Save a backup" }).click();
    await expect(page.getByRole("alert")).toHaveText(sentence);
    await expect(page.getByText("Never backed up.")).toBeVisible();
  });
}

/** Stand in for the Windows app: `answer` is what its save command gives back. */
async function mockWindowsApp(page: Page, answer: { name: string | null } | { error: string }) {
  await page.addInitScript((given) => {
    const saves: unknown[] = [];
    Object.assign(window, {
      __saves: saves,
      showSaveFilePicker: () => {
        throw new Error("the browser's own save dialog was used");
      },
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: unknown) => {
          if (command === "secrets_status") {
            const none = { set: false, hint: null, source: null };
            return { rawg: none, steam: none, opencritic: none };
          }
          if (command !== "save_backup_cmd") return null;
          saves.push(args);
          if ("error" in given) throw given.error;
          return given.name;
        },
      },
    });
  }, answer);
}

test("the Windows app saves through its own command", async ({ page }) => {
  await mockWindowsApp(page, { name: "mine.json" });
  await openSettings(page);
  await page.getByRole("button", { name: "Save a backup" }).click();
  await expect(page.getByText("Saved and checked: mine.json.")).toBeVisible();
  await expect(page.getByText(/Last backup:/)).toBeVisible();
  const [save] = await page.evaluate(() => (window as any).__saves);
  expect(save.suggestedName).toMatch(/^game-tracker-backup-.*\.json$/);
  expect(JSON.parse(save.contents).format).toBe("game-tracker-backup");
});

test("closing the Windows save window is not an error and does not count as a backup", async ({ page }) => {
  await mockWindowsApp(page, { name: null });
  await openSettings(page);
  await page.getByRole("button", { name: "Save a backup" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__saves.length)).toBe(1);
  await expect(page.getByRole("button", { name: "Save a backup" })).toBeEnabled();
  await expect(page.getByText("Never backed up.")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a failed save in the Windows app shows its sentence and is not a backup", async ({ page }) => {
  const error = "The backup was not saved, because Windows doesn't allow writing there. Pick another folder.";
  await mockWindowsApp(page, { error });
  await openSettings(page);
  await page.getByRole("button", { name: "Save a backup" }).click();
  await expect(page.getByRole("alert")).toHaveText(error);
  await expect(page.getByText("Never backed up.")).toBeVisible();
});

test("the import wizard points a backup file to Settings", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Choose a file" }).click();
  await page.locator('input[type="file"][accept=".csv,.json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "game-tracker-backup" })),
  });
  await expect(page.getByText("Restore it in Settings, under Keys and data.")).toBeVisible();
});
