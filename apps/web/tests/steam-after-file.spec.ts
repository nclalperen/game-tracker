import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";

const FILE = "Title,Status,Price,Currency\nTunic,Beaten,20,EUR\nFez,Playing,3,EUR\n";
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

/** Opens the wizard with a Steam account whose games are faked. */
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
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string) => {
          if (command in commands) return commands[command];
          if (command.startsWith("plugin:")) return null;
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

async function chooseFile(page: Page) {
  await page
    .locator('input[type="file"][accept=".csv,.json"]')
    .setInputFiles({ name: "games.csv", mimeType: "text/csv", buffer: Buffer.from(FILE) });
  await expect(step(page, "Map columns")).toBeVisible();
}

const fetchSteam = (page: Page) => page.getByTitle("Fetch owned games from Steam").click();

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
