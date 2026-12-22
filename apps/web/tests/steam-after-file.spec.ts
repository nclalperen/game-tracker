import { expect, test, type Locator, type Page } from "@playwright/test";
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

/** Makes Steam fail with a message, or answer without games. */
const spoilSteam = (page: Page, how: "fails" | "has no games") =>
  page.evaluate((how) => {
    const tauri = (window as unknown as { __TAURI_INTERNALS__: { invoke: (command: string) => Promise<unknown> } })
      .__TAURI_INTERNALS__;
    const { invoke } = tauri;
    tauri.invoke = async (command) => {
      const answer = await invoke(command);
      if (command !== "steam_get_owned_games") return answer;
      if (how === "fails") throw "HTTP status 403";
      return [];
    };
  }, how);

const STEAM_ERRORS = {
  fails: "Steam refused the request. Check your Steam key in Settings, and that your profile is public.",
  "has no games": "Steam did not return any owned games (library may be private).",
};

for (const how of ["fails", "has no games"] as const) {
  for (const first of ["Steam", "the file"] as const) {
    test(`a file that is still being read goes on when Steam ${how}, ${first} being ready first`, async ({ page }) => {
      await openWizard(page);
      await spoilSteam(page, how);
      await hold(page, "steam");
      await hold(page, "file");
      await pickFile(page, FILE);
      await fetchSteam(page);
      await expect(button(page, "Fetching...")).toBeVisible();
      if (first === "Steam") {
        await letGo(page, "steam");
        await expect(page.getByRole("alert")).toHaveText(STEAM_ERRORS[how]);
        await letGo(page, "file");
      } else {
        await letGo(page, "file");
        await page.waitForTimeout(500);
        await expect(step(page, "Select source")).toBeVisible();
        await letGo(page, "steam");
      }
      await expect(step(page, "Map columns")).toBeVisible();
      await expect(page.getByRole("alert")).toHaveText(STEAM_ERRORS[how]);
      await button(page, "Continue").click();
      await importShown(page, FILE_ROWS);
    });
  }
}

test("a file that was read before Steam answers with games does not replace them", async ({ page }) => {
  await openWizard(page);
  await hold(page, "steam");
  await hold(page, "file");
  await pickFile(page, FILE);
  await fetchSteam(page);
  await letGo(page, "file");
  await page.waitForTimeout(500);
  await letGo(page, "steam");
  await importShown(page, STEAM_ROWS);
});

test("a file that cannot be read says so next to the error of Steam", async ({ page }) => {
  await openWizard(page);
  await spoilSteam(page, "fails");
  await hold(page, "file");
  await pickFile(page, "");
  await fetchSteam(page);
  await expect(page.getByRole("alert")).toHaveText(STEAM_ERRORS.fails);
  await letGo(page, "file");
  await expect(page.getByRole("alert")).toHaveText(`${STEAM_ERRORS.fails} No rows detected in file.`);
});

test("the message about a file that cannot be read is gone in the review of the Steam games", async ({ page }) => {
  await openWizard(page);
  await hold(page, "steam");
  await fetchSteam(page);
  await pickFile(page, "");
  await expect(page.getByRole("alert")).toHaveText("No rows detected in file.");
  await letGo(page, "steam");
  await expect(page.getByText("2 games are new.")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

/** Where everything stands that can be pressed or read as a row. */
const places = (page: Page) =>
  page.locator("dialog[open]").evaluate((dialog) =>
    [...dialog.querySelectorAll("button, input, select, label, tbody tr")].map((el) => {
      const { right, top, height } = el.getBoundingClientRect();
      return [el.tagName, el.textContent?.replace("Fetching...", "Import from Steam"), right, top, height];
    }),
  );

const LIST = "Hollow Knight: https://store.steampowered.com/app/367520\nInside\nLimbo\nBraid\nGris\nAbzu\nshopping list\n";

for (const [width, height] of [
  [1280, 900],
  [375, 667],
]) {
  /** Aims the mouse, lets Steam answer, and presses once the message is there. */
  const pressAfterMessage = async (page: Page, target: Locator) => {
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    const before = await places(page);
    await letGo(page, "steam");
    await expect(notLoaded(page)).toHaveText(NOT_LOADED);
    expect(await places(page)).toEqual(before);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };

  test.describe(`at ${width} px, the message about the Steam games moves nothing`, () => {
    test.use({ viewport: { width, height } });

    test("while the file is read", async ({ page }) => {
      await openWizard(page);
      await hold(page, "steam");
      await hold(page, "file");
      await fetchSteam(page);
      await pickFile(page, FILE);
      await expect(button(page, "Fetching...")).toBeVisible();
      const chooser = page.waitForEvent("filechooser");
      await pressAfterMessage(page, page.getByText("Select a file"));
      await chooser;
    });

    test("under a press on Continue", async ({ page }) => {
      await chooseFileWhileFetching(page);
      await pressAfterMessage(page, button(page, "Continue"));
      await importShown(page, FILE_ROWS);
    });

    test("under a press on Import rows", async ({ page }) => {
      await chooseFileWhileFetching(page);
      await button(page, "Continue").click();
      await expect(page.getByText("2 games are new.")).toBeVisible();
      await page.getByLabel("Start desktop enrichment after import").uncheck();
      await pressAfterMessage(page, button(page, "Import rows"));
      await expect(page.getByText("2 newly imported rows are ready for enrichment.")).toBeVisible();
    });

    test("under a press on a line of a list", async ({ page }) => {
      await chooseFileWhileFetching(page, LIST);
      await button(page, "Continue").click();
      await pressAfterMessage(page, page.getByRole("checkbox", { name: "shopping list" }));
      await expect(page.getByRole("checkbox", { name: "shopping list" })).not.toBeChecked();
      await expect(step(page, "Review & import").locator("fieldset input:not(:checked)")).toHaveCount(1);
    });

    test("when Steam is asked for again", async ({ page }) => {
      await chooseFileWhileFetching(page);
      await letGo(page, "steam");
      await expect(notLoaded(page)).toBeVisible();
      await button(page, "Back").click();
      const before = await places(page);
      await hold(page, "steam");
      await fetchSteam(page);
      await expect(button(page, "Fetching...")).toBeVisible();
      await expect(notLoaded(page)).toHaveCount(0);
      expect((await places(page)).map(([, , , top]) => top)).toEqual(before.map(([, , , top]) => top));
    });
  });
}

const WAITS = "Your file is read and waits for Steam's answer; it opens if Steam brings no games.";
const NO_ROWS = "No rows detected in file.";

test("the sentence about the waiting file is gone in the review of the Steam games", async ({ page }) => {
  await openWizard(page);
  await hold(page, "steam");
  await hold(page, "file");
  await pickFile(page, FILE);
  await fetchSteam(page);
  await expect(button(page, "Fetching...")).toBeVisible();
  await expect(page.getByText(WAITS)).toHaveCount(0);
  await letGo(page, "file");
  await expect(page.getByText(WAITS)).toBeVisible();
  await letGo(page, "steam");
  await importShown(page, STEAM_ROWS);
  await expect(page.getByText(WAITS)).toHaveCount(0);
});

test("a file chosen instead of the waiting one does not wait", async ({ page }) => {
  await openWizard(page);
  await hold(page, "steam");
  await hold(page, "file");
  await pickFile(page, UNKNOWN_FILE);
  await fetchSteam(page);
  await letGo(page, "file");
  await expect(page.getByText(WAITS)).toBeVisible();
  await chooseFile(page);
  await expect(page.getByText(WAITS)).toHaveCount(0);
  await letGo(page, "steam");
  await expect(notLoaded(page)).toHaveText(NOT_LOADED);
  await button(page, "Continue").click();
  await importShown(page, FILE_ROWS);
});

for (const chosen of ["the file", "Steam"] as const) {
  for (const first of ["the file", "Steam"] as const) {
    test(`both errors are shown, ${chosen} being chosen first and ${first} failing first`, async ({ page }) => {
      await openWizard(page);
      await spoilSteam(page, "fails");
      await hold(page, "steam");
      await hold(page, "file");
      if (chosen === "the file") await pickFile(page, "");
      await fetchSteam(page);
      await expect(button(page, "Fetching...")).toBeVisible();
      if (chosen === "Steam") await pickFile(page, "");
      if (first === "the file") {
        await letGo(page, "file");
        await expect(page.getByRole("alert")).toHaveText(NO_ROWS);
        // The room for the message about the Steam games is no empty gap next to the red one.
        await expect(page.getByText("Your Steam library is still being fetched.")).toBeVisible();
        const before = await places(page);
        await letGo(page, "steam");
        await expect(page.getByRole("alert")).toHaveText(`${STEAM_ERRORS.fails} ${NO_ROWS}`);
        expect(await places(page)).toEqual(before);
      } else {
        await letGo(page, "steam");
        await expect(page.getByRole("alert")).toHaveText(STEAM_ERRORS.fails);
        await letGo(page, "file");
        await expect(page.getByRole("alert")).toHaveText(`${STEAM_ERRORS.fails} ${NO_ROWS}`);
      }
      await expect(page.getByText(STEAM_ERRORS.fails)).toBeVisible();
      await expect(page.getByText(NO_ROWS)).toBeVisible();
    });
  }
}

for (const [width, height] of [
  [1280, 900],
  [375, 667],
]) {
  /** Aims the mouse, waits for a change that must move nothing, and presses. */
  const pressAfter = async (page: Page, target: Locator, change: () => Promise<void>) => {
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const before = await places(page);
    await change();
    expect(await places(page)).toEqual(before);
    await page.mouse.down();
    await page.mouse.up();
  };

  test.describe(`at ${width} px, nothing moves`, () => {
    test.use({ viewport: { width, height } });

    test("when a file is chosen while Steam is fetched", async ({ page }) => {
      await openWizard(page);
      await hold(page, "steam");
      await hold(page, "file");
      await fetchSteam(page);
      await expect(button(page, "Fetching...")).toBeVisible();
      const chooser = page.waitForEvent("filechooser");
      await pressAfter(page, page.getByText("Select a file"), async () => {
        await pickFile(page, FILE);
        await page.waitForTimeout(200);
      });
      await chooser;
    });

    test("when the file waits for Steam, and says so", async ({ page }) => {
      await openWizard(page);
      await spoilSteam(page, "fails");
      await hold(page, "steam");
      await hold(page, "file");
      await pickFile(page, FILE);
      await fetchSteam(page);
      await expect(button(page, "Fetching...")).toBeVisible();
      const chooser = page.waitForEvent("filechooser");
      await pressAfter(page, page.getByText("Select a file"), async () => {
        await letGo(page, "file");
        await expect(page.getByRole("status").filter({ hasText: WAITS })).toBeVisible();
      });
      await chooser;
      await letGo(page, "steam");
      await expect(step(page, "Map columns")).toBeVisible();
      await expect(page.getByText(WAITS)).toHaveCount(0);
    });

    for (const how of ["fails", "has no games"] as const) {
      const fetchAndSpoil = async (page: Page) => {
        await openWizard(page);
        await spoilSteam(page, how);
        await hold(page, "steam");
        await fetchSteam(page);
        await expect(button(page, "Fetching...")).toBeVisible();
      };
      const steamAnswers = async (page: Page) => {
        await letGo(page, "steam");
        await expect(page.getByRole("alert")).toHaveText(STEAM_ERRORS[how]);
        await expect(page.getByRole("status").filter({ hasText: "Steam" })).toHaveCount(0);
      };

      test(`on the first step when Steam ${how}`, async ({ page }) => {
        await fetchAndSpoil(page);
        const chooser = page.waitForEvent("filechooser");
        await pressAfter(page, page.getByText("Select a file"), () => steamAnswers(page));
        await chooser;
      });

      test(`under a press on Continue when Steam ${how}`, async ({ page }) => {
        await fetchAndSpoil(page);
        await chooseFile(page);
        await pressAfter(page, button(page, "Continue"), () => steamAnswers(page));
        await importShown(page, FILE_ROWS);
      });

      test(`under a press on Import rows when Steam ${how}`, async ({ page }) => {
        await fetchAndSpoil(page);
        await chooseFile(page);
        await button(page, "Continue").click();
        await expect(page.getByText("2 games are new.")).toBeVisible();
        await page.getByLabel("Start desktop enrichment after import").uncheck();
        await pressAfter(page, button(page, "Import rows"), () => steamAnswers(page));
        await expect(page.getByText("2 newly imported rows are ready for enrichment.")).toBeVisible();
      });
    }

    test("when the message about the Steam games comes next to an error", async ({ page }) => {
      await chooseFileWhileFetching(page);
      await page.getByRole("combobox", { name: /^Title/ }).selectOption("");
      await button(page, "Continue").click();
      await expect(page.getByRole("alert")).toHaveText("Map at least the Title column.");
      await pressAfter(page, button(page, "Back"), async () => {
        await letGo(page, "steam");
        await expect(notLoaded(page)).toHaveText(NOT_LOADED);
      });
      await expect(step(page, "Select source")).toBeVisible();
    });
  });
}

const INTRO = /^Import a CSV or JSON export of your library\./;
const FETCHING = "Fetching your Steam library...";

for (const [width, height] of [
  [1280, 900],
  [375, 667],
]) {
  test.describe(`at ${width} px, the plain Steam import moves nothing`, () => {
    test.use({ viewport: { width, height } });

    test("from the open window to Steam's error", async ({ page }) => {
      await openWizard(page);
      await expect(page.getByTitle("Fetch owned games from Steam")).toBeVisible();
      await expect(page.getByText(INTRO)).toBeVisible();
      const before = await places(page);
      await spoilSteam(page, "fails");
      await hold(page, "steam");
      await fetchSteam(page);
      await expect(button(page, "Fetching...")).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: FETCHING })).toBeVisible();
      expect(await places(page)).toEqual(before);
      await letGo(page, "steam");
      await expect(page.getByRole("alert")).toHaveText(STEAM_ERRORS.fails);
      await expect(page.getByText(FETCHING)).toHaveCount(0);
      expect(await places(page)).toEqual(before);
    });

    for (const target of ["Sync wishlist", "Select a file"]) {
      for (const wait of [30, 150]) {
        test(`under a press on ${target} ${wait} ms after the click`, async ({ page }) => {
          await openWizard(page);
          await expect(page.getByTitle("Fetch owned games from Steam")).toBeVisible();
          await hold(page, "steam");
          const middle = async (what: Locator) => {
            const box = (await what.boundingBox())!;
            return [box.x + box.width / 2, box.y + box.height / 2] as const;
          };
          const steam = await middle(button(page, "Import from Steam"));
          const aim = await middle(page.getByText(target, { exact: true }));
          await page.evaluate(() => {
            const pressed: (string | null | undefined)[] = [];
            Object.assign(window, { pressed });
            const note = (event: Event) => pressed.push((event.target as Element).closest("button, label")?.textContent);
            document.addEventListener("mousedown", note, true);
          });
          await page.mouse.click(...steam);
          await page.waitForTimeout(wait);
          await page.mouse.click(...aim);
          await expect(button(page, "Fetching...")).toBeVisible();
          const pressed = await page.evaluate(() => (window as unknown as { pressed: string[] }).pressed);
          expect(pressed).toEqual(["Import from Steam", expect.stringContaining(target)]);
        });
      }
    }
  });
}

test("the sentence about the fetch is gone in the review of the Steam games", async ({ page }) => {
  await openWizard(page);
  await hold(page, "steam");
  await fetchSteam(page);
  await expect(page.getByText(FETCHING)).toBeVisible();
  await letGo(page, "steam");
  await importShown(page, STEAM_ROWS);
  await expect(page.getByText(FETCHING)).toHaveCount(0);
});
