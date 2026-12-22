import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";

const FILE = "Title,Status,Price,Currency\nTunic,Beaten,20,EUR\nFez,Playing,3,EUR\n";
/** Games that no list in the app knows, so that their look-up has to ask. */
const UNKNOWN_FILE = "Title,Status\nZzyx Nowhere One,Beaten\nZzyx Nowhere Two,Playing\n";
const FILE_ROWS = [
  ["Fez", "PC", "Playing", "everyone", "€3", "-"],
  ["Tunic", "PC", "Beaten", "everyone", "€20", "-"],
];
const STEAM_ROWS = [
  ["Celeste", "PC", "Owned", "everyone", "-", "2"],
  ["Hades", "PC", "Owned", "everyone", "-", "1.5"],
];

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const step = (page: Page, name: string) => page.getByRole("group", { name, exact: true });

/** Opens the wizard with a Steam account whose games are faked. What is on hold answers after `letGo`. */
async function openWizard(page: Page) {
  await page.addInitScript(() => {
    const commands: Record<string, unknown> = {
      steam_get_owned_games: [
        { appid: 1145360, name: "Hades", playtime_forever_min: 90, has_visible_stats: false },
        { appid: 504230, name: "Celeste", playtime_forever_min: 120, has_visible_stats: false },
      ],
      steam_get_recently_played: [],
      steam_scan_manifests: [],
    };
    const gates: Record<string, { wait: Promise<void>; open: () => void }> = {};
    const readText = File.prototype.text;
    File.prototype.text = async function () {
      await gates.file?.wait;
      return readText.call(this);
    };
    Object.assign(window, {
      hold: (what: string) => {
        let open = () => {};
        const wait = new Promise<void>((resolve) => (open = resolve));
        gates[what] = { wait, open };
      },
      letGo: (what: string) => gates[what].open(),
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string) => {
          if (command === "steam_get_owned_games") await gates.steam?.wait;
          if (command in commands) return commands[command];
          if (command.startsWith("plugin:")) return null;
          await gates.lookUp?.wait;
          throw `${command} is not mocked`;
        },
      },
    });
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const { setSetting } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await setSetting("steam.myId", "76561197960287930");
  });
  await page.goto("/");
  await page.getByRole("button", { name: /^(Choose a file|Import games)$/ }).click();
}

const pickFile = (page: Page, text: string) =>
  page
    .locator('input[type="file"][accept=".csv,.json"]')
    .setInputFiles({ name: "games.csv", mimeType: "text/csv", buffer: Buffer.from(text) });

async function chooseFile(page: Page, text = FILE) {
  await pickFile(page, text);
  await expect(step(page, "Map columns")).toBeVisible();
}

type Gated = { hold: (what: string) => void; letGo: (what: string) => void };
const hold = (page: Page, what: "steam" | "lookUp" | "file") =>
  page.evaluate((name) => (window as unknown as Gated).hold(name), what);
const letGo = (page: Page, what: "steam" | "lookUp" | "file") =>
  page.evaluate((name) => (window as unknown as Gated).letGo(name), what);

const fetchSteam = (page: Page) => page.getByTitle("Fetch owned games from Steam").click();

/** Opens the wizard and chooses a file while Steam has not answered yet. */
async function chooseFileWhileFetching(page: Page, text?: string) {
  await openWizard(page);
  await hold(page, "steam");
  await fetchSteam(page);
  await expect(button(page, "Fetching...")).toBeVisible();
  await chooseFile(page, text);
}

const NOT_LOADED =
  'Your Steam games were not loaded because you chose a file; press "Import from Steam" in the step "Select source" to fetch them again.';
const notLoaded = (page: Page) => page.getByRole("status").filter({ hasText: "Steam games" });

/** Lets Steam answer, and checks that the step stays as it was, but for the message above it. */
async function expectSteamLeavesAlone(page: Page, name: string) {
  const content = () =>
    step(page, name).evaluate((el) => [
      el.textContent,
      ...[...el.querySelectorAll<HTMLInputElement>("input, select")].map((field) => `${field.value} ${field.checked}`),
    ]);
  const before = await content();
  await letGo(page, "steam");
  await expect(notLoaded(page)).toHaveText(NOT_LOADED);
  expect(await content()).toEqual(before);
}

/** Checks the rows of the review, imports them, and checks that just those are in the library. */
async function importShown(page: Page, expected: string[][]) {
  await expect(step(page, "Review & import")).toBeVisible();
  await expect(page.getByText("2 games are new.")).toBeVisible();
  const rows = page.getByRole("region", { name: "After the import" }).locator("tbody tr[data-index]");
  await expect(rows).toHaveCount(2);
  const shown = await rows.evaluateAll((all) => all.map((row) => [...row.children].map((cell) => cell.textContent)));
  expect(shown.sort((a, b) => String(a).localeCompare(String(b)))).toEqual(expected);

  await page.getByLabel("Start desktop enrichment after import").uncheck();
  await button(page, "Import rows").click();
  await expect(page.getByText("2 newly imported rows are ready for enrichment.")).toBeVisible();
  const { identities, library } = await dumpStores(page);
  const saved = library.map((row) => [identities.find(({ id }) => id === row.identityId)?.title, row.status]);
  expect(saved.sort((a, b) => String(a).localeCompare(String(b)))).toEqual(expected.map((row) => [row[0], row[2]]));
  expect(identities).toHaveLength(2);
}

test("Steam after a file that was only chosen leads to the Steam games", async ({ page }) => {
  await openWizard(page);
  await chooseFile(page);
  await button(page, "Back").click();
  await fetchSteam(page);
  await importShown(page, STEAM_ROWS);
});

test("Steam after a file that was already reviewed leads to the Steam games", async ({ page }) => {
  await openWizard(page);
  await chooseFile(page);
  await button(page, "Continue").click();
  await expect(step(page, "Review & import")).toBeVisible();
  await button(page, "Back").click();
  await button(page, "Back").click();
  await fetchSteam(page);
  await importShown(page, STEAM_ROWS);
});

test("a file after Steam leads to the rows of the file alone", async ({ page }) => {
  await openWizard(page);
  await fetchSteam(page);
  await expect(step(page, "Review & import")).toBeVisible();
  await button(page, "Back").click();
  // Steam has no columns to match, so this goes on to the first step.
  await button(page, "Back").click();
  await chooseFile(page);
  await button(page, "Continue").click();
  await importShown(page, FILE_ROWS);
});

test("a file chosen while Steam is fetched stays on the columns", async ({ page }) => {
  await chooseFileWhileFetching(page);
  await page.getByRole("combobox", { name: /^Status/ }).selectOption("");
  await expectSteamLeavesAlone(page, "Map columns");
  await page.getByRole("combobox", { name: /^Status/ }).selectOption("Status");
  await button(page, "Continue").click();
  await importShown(page, FILE_ROWS);
});

test("a file chosen while Steam is fetched stays in the review", async ({ page }) => {
  await chooseFileWhileFetching(page);
  await button(page, "Continue").click();
  await expect(page.getByText("2 games are new.")).toBeVisible();
  await page.getByLabel("Start desktop enrichment after import").uncheck();
  await expectSteamLeavesAlone(page, "Review & import");
  await importShown(page, FILE_ROWS);
});

test("a file imported while Steam is fetched stays on the last step", async ({ page }) => {
  await chooseFileWhileFetching(page);
  await button(page, "Continue").click();
  await importShown(page, FILE_ROWS);
  await expectSteamLeavesAlone(page, "Enrich metadata");
  expect((await dumpStores(page)).library).toHaveLength(2);

  // The message names the way to the Steam games, and it is gone once that is taken.
  await button(page, "Start over").click();
  await fetchSteam(page);
  await expect(step(page, "Review & import")).toBeVisible();
  await expect(notLoaded(page)).toHaveCount(0);
});

test("the look-up of a file stays when Steam answers, also once it has ended", async ({ page }) => {
  await chooseFileWhileFetching(page, UNKNOWN_FILE);
  await button(page, "Continue").click();
  await hold(page, "lookUp");
  await button(page, "Import rows").click();
  await expect(page.getByText(/^2 of 2 rows remaining/)).toBeVisible();
  await expect(page.getByText("Fetching", { exact: true })).toHaveCount(2);
  await expectSteamLeavesAlone(page, "Enrich metadata");

  await letGo(page, "lookUp");
  await expect(page.getByText("No enrichment session active.")).toBeVisible({ timeout: 30_000 });
  await expect(step(page, "Enrich metadata")).toBeVisible();
  await expect(notLoaded(page)).toHaveText(NOT_LOADED);
});

test("a file that cannot be read does not keep the Steam games out", async ({ page }) => {
  await openWizard(page);
  await hold(page, "steam");
  await fetchSteam(page);
  await pickFile(page, "");
  await expect(page.getByText("No rows detected in file.")).toBeVisible();
  await letGo(page, "steam");
  await importShown(page, STEAM_ROWS);
});

test("a file that is still being read when Steam answers is kept", async ({ page }) => {
  await openWizard(page);
  await hold(page, "steam");
  await hold(page, "file");
  await fetchSteam(page);
  await pickFile(page, FILE);
  await letGo(page, "steam");
  await expect(notLoaded(page)).toHaveText(NOT_LOADED);
  await expect(step(page, "Select source")).toBeVisible();
  await letGo(page, "file");
  await expect(step(page, "Map columns")).toBeVisible();
  await expect(notLoaded(page)).toHaveText(NOT_LOADED);
});

test("a file that is still being read when Steam is asked for does not replace the Steam games", async ({ page }) => {
  await openWizard(page);
  await hold(page, "file");
  await pickFile(page, FILE);
  await fetchSteam(page);
  await expect(step(page, "Review & import")).toBeVisible();
  await letGo(page, "file");
  await importShown(page, STEAM_ROWS);
});
