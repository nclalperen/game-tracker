import { expect, test, type Locator, type Page } from "@playwright/test";
import { comparable, dumpStores } from "./data-helpers";

type Commands = Record<string, unknown>;

/** What the desktop side says. A `throws` is an error; the Steam ID in Settings is a profile name. */
const ANSWERS: Commands = {
  secrets_status: Object.fromEntries(
    ["rawg", "steam", "opencritic"].map((name) => [name, { set: name !== "rawg", hint: null, source: name === "rawg" ? null : "store" }]),
  ),
  secrets_read: { throws: { code: "missing_key", provider: "rawg", message: "Add your RAWG key in Settings first." } },
  sessions_supported_cmd: false,
  get_opencritic_score: 92.6,
  get_steam_price_try: { price: 6.24, currency: "USD" },
  hltb_search: { main_median_hours: 9, source: "hltb" },
  steam_resolve_vanity: "76561190000000001",
  steam_get_owned_games: [{ appid: 1145360, name: "Hades", playtime_forever_min: 1500, playtime_2weeks_min: 60, rtime_last_played: 1760000000, has_visible_stats: true }],
  steam_get_player_achievements: { steamid: "76561190000000001", appid: 1145360, unlocked: 3, total: 49, items: [] },
  steam_get_recently_played: [{ appid: 1145360, name: "Hades", playtime_2weeks_min: 60, playtime_forever_min: 1500 }],
};

const LOOKUPS = ["OpenCritic score", "Metacritic score", "HowLongToBeat hours", "IGDB data", "Steam price", "Steam playtime"];

type Game = { title?: string; game?: object; entry?: object };

/** The game from the planner's measurements, with every field filled in. */
const FILLED: Game = {
  game: { ttbMedianMainH: 33, ttbSource: "manual", mcScore: 77, criticScoreSource: "metacritic" },
  entry: { accountId: "epic", price: 12.5, currencyCode: "EUR", ttbMedianMainH: 33, mcScore: 77 },
};

/** Opens the library with one game and the edit window on it. Answers wait while `window.__hold` is set. */
async function openEditor(page: Page, { title = "Hades", game, entry }: Game = {}, answers: Commands = {}) {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  await page.addInitScript((answers) => {
    localStorage.setItem("oc_enabled", "1");
    localStorage.setItem("igdb_enabled", "1");
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string) => {
          if (command.startsWith("plugin:")) return null;
          if (!(command in answers)) throw `${command} is not mocked`;
          while ((window as any).__hold) await new Promise((done) => setTimeout(done, 20));
          const answer = answers[command] as { throws?: unknown } | null;
          if (answer && typeof answer === "object" && "throws" in answer) throw answer.throws;
          return answer;
        },
      },
    });
  }, { ...ANSWERS, ...answers } as Record<string, unknown>);
  await page.goto("/");
  await page.evaluate(
    async ([title, game, entry]) => {
      const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
      await db.settings.put({ key: "steam.myId", value: "zzyx-fan" });
      await db.accounts.put({ id: "epic", label: "Epic", platform: "PC" });
      await db.identities.put({ id: "g", title, platform: "PC", appid: 1145360, ...game });
      await db.library.put({ id: "e", identityId: "g", memberId: "everyone", status: "Backlog", ...entry });
      const plannedISO = "2026-01-01T00:00:00.000Z";
      await db.plans.add({ identityId: "g", createdAtISO: plannedISO, updatedAtISO: plannedISO, doneCount: 0, steps: [{ minutes: 60, done: false }] });
    },
    [title, game, entry] as const,
  );
  await page.reload();
  return reopen(page);
}

async function reopen(page: Page) {
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page.getByRole("button", { name: /^Edit / }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Steam app ID or store address")).not.toHaveValue("");
  return dialog;
}

const lookUp = (dialog: Locator, name: string) => dialog.getByRole("button", { name, exact: true }).click();
/** The label around a list also holds its options, so a list is found by its role. */
const field = (dialog: Locator, label: string) =>
  dialog.getByLabel(label, { exact: true }).or(dialog.getByRole("combobox", { name: label }));
const status = (dialog: Locator) => dialog.getByRole("status");
const everything = async (page: Page) => comparable(await dumpStores(page));

async function save(dialog: Locator) {
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** The saved entry and game, without the fields that are not set. */
async function saved(page: Page) {
  const { library, identities } = await everything(page);
  const { id: _entry, identityId: _of, memberId: _who, priceTRY: _old, ...entry } = library[0];
  const { id: _game, title: _title, platform: _platform, ...game } = identities[0];
  return { entry, game };
}

const WAYS: Record<string, (page: Page) => Promise<unknown>> = {
  Cancel: (page) => page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click(),
  Close: (page) => page.getByRole("dialog").getByRole("button", { name: "Close" }).click(),
  Escape: (page) => page.keyboard.press("Escape"),
};

for (const [kind, game] of [["a filled", FILLED], ["an empty", {}]] as const) {
  for (const [way, close] of Object.entries(WAYS)) {
    test(`${way} leaves ${kind} game as it was after every look-up, also one that answers late`, async ({ page }) => {
      let dialog = await openEditor(page, game);
      await page.waitForTimeout(500); // The page's own start may still save settings.
      const before = await everything(page);
      const leave = async () => {
        await close(page);
        await expect(dialog).toBeHidden();
      };

      for (const name of LOOKUPS) {
        await lookUp(dialog, name);
        await expect(status(dialog), name).toHaveText(/Press (Save|“Use it”)/);
        await leave();
        expect(await everything(page), name).toEqual(before);

        // The local lists of HowLongToBeat and Metacritic answer at once, so only the others can wait.
        dialog = await reopen(page);
        await page.evaluate(() => Object.assign(window, { __hold: true }));
        await lookUp(dialog, name);
        await leave();
        await page.evaluate(() => Object.assign(window, { __hold: false }));
        await page.waitForTimeout(300);
        expect(await everything(page), `${name}, late`).toEqual(before);
        dialog = await reopen(page);
      }

      await field(dialog, "Steam app ID or store address").fill("https://store.steampowered.com/app/620/Portal_2/");
      await leave();
      expect(await everything(page), "Steam app ID").toEqual(before);
    });
  }
}

test("a slow HowLongToBeat answer after Cancel or Save saves nothing", async ({ page }) => {
  let dialog = await openEditor(page, { ...FILLED, title: "Zzyx Nowhere" });
  const { game } = await saved(page);
  for (const button of ["Cancel", "Save"]) {
    await page.evaluate(() => Object.assign(window, { __hold: true }));
    await lookUp(dialog, "HowLongToBeat hours");
    await field(dialog, "Hours to beat").fill("40");
    await dialog.getByRole("button", { name: button, exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.evaluate(() => Object.assign(window, { __hold: false }));
    await page.waitForTimeout(400);
    expect((await saved(page)).game).toEqual({ ...game, ttbMedianMainH: button === "Save" ? 40 : 33 });
    if (button === "Cancel") dialog = await reopen(page);
  }
});

const hoursInDetails = async (page: Page, title: string) => {
  await page.getByRole("button", { name: title, exact: true }).click();
  return page.getByRole("complementary", { name: `${title} details` });
};

test("a look-up fills the empty fields, and Save keeps the values and where they came from", async ({ page }) => {
  const dialog = await openEditor(page);
  for (const name of LOOKUPS) {
    await lookUp(dialog, name);
    await expect(status(dialog)).toHaveText(/Press Save to keep it\.$/);
  }
  await expect(field(dialog, "Hours to beat")).toHaveValue("23.1");
  await expect(field(dialog, "Status")).toHaveValue("Backlog");
  await save(dialog);
  const { entry, game } = await saved(page);
  expect(entry).toMatchObject({ status: "Backlog", price: 6.24, currencyCode: "USD", playtimeForeverMin: 1500, accountId: "steam", source: "steam" });
  expect(game).toMatchObject({ ttbMedianMainH: 23.1, ttbSource: "hltb-local", ocScore: 93, mcScore: 93, criticScoreSource: "metacritic" });
  expect(game.igdbCoverId).toBeTruthy();
  const stores = await dumpStores(page);
  expect(stores.settings.find(({ key }) => key === "steam.myId")?.value).toBe("76561190000000001");
  expect([stores.steamOwned.length, stores.steamRecent.length, stores.steamAchievements.length]).toEqual([1, 1, 1]);
  await expect((await hoursInDetails(page, "Hades")).getByText("HLTB").first()).toBeVisible();
});

test("a filled field stays, and the found value beside it can be taken", async ({ page }) => {
  let dialog = await openEditor(page, FILLED);
  const beside = { "OpenCritic score": null, "Metacritic score": "Metacritic says 93.", "HowLongToBeat hours": "HowLongToBeat says 23.1.", "Steam price": "Steam says $6.24.", "Steam playtime": "Steam suggests Playing." };
  for (const [name, says] of Object.entries(beside)) {
    await lookUp(dialog, name);
    await expect(status(dialog)).not.toHaveText("");
    if (says) await expect(dialog.getByText(says, { exact: true })).toBeVisible();
  }
  for (const [label, value] of Object.entries({ Status: "Backlog", "Hours to beat": "33", "Price you paid": "12.5", Currency: "EUR", "OpenCritic score": "93", "Metacritic score": "77" })) {
    await expect(field(dialog, label), label).toHaveValue(value);
  }
  await save(dialog);
  let { entry, game } = await saved(page);
  // The account stays, although Steam's playtime was saved.
  expect(entry).toMatchObject({ status: "Backlog", price: 12.5, currencyCode: "EUR", accountId: "epic", playtimeForeverMin: 1500 });
  expect(game).toMatchObject({ ttbMedianMainH: 33, ttbSource: "manual", ocScore: 93, mcScore: 77, criticScoreSource: "metacritic" });
  await expect((await hoursInDetails(page, "Hades")).getByText("Your own").first()).toBeVisible();

  dialog = await reopen(page);
  await lookUp(dialog, "HowLongToBeat hours");
  await dialog.getByRole("button", { name: "Use it" }).click();
  await expect(field(dialog, "Hours to beat")).toHaveValue("23.1");
  await expect(field(dialog, "Hours to beat")).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Use it" })).toHaveCount(0);
  await lookUp(dialog, "Steam price");
  await dialog.getByRole("button", { name: "Use it" }).click();
  await save(dialog);
  ({ entry, game } = await saved(page));
  expect(entry).toMatchObject({ price: 6.24, currencyCode: "USD", ttbMedianMainH: 23.1 });
  expect(game).toMatchObject({ ttbMedianMainH: 23.1, ttbSource: "hltb-local" });
  await expect(page.getByRole("complementary", { name: "Hades details" }).getByText("HLTB").first()).toBeVisible();
});

test("a value typed while the answer was on its way stays", async ({ page }) => {
  const dialog = await openEditor(page, { title: "Zzyx Nowhere" });
  await page.evaluate(() => Object.assign(window, { __hold: true }));
  await lookUp(dialog, "HowLongToBeat hours");
  await field(dialog, "Hours to beat").fill("40");
  await page.evaluate(() => Object.assign(window, { __hold: false }));
  await expect(dialog.getByText("HowLongToBeat says 9.", { exact: true })).toBeVisible();
  await expect(field(dialog, "Hours to beat")).toHaveValue("40");
  await save(dialog);
  expect((await saved(page)).game).toMatchObject({ ttbMedianMainH: 40, ttbSource: "manual" });
});

test("a picked status is not replaced, and the suggested one follows it", async ({ page }) => {
  const dialog = await openEditor(page);
  await lookUp(dialog, "Steam playtime");
  await expect(status(dialog)).toHaveText("Steam says you played 25 h. Press Save to keep it.");
  await expect(dialog.getByText("Steam suggests Playing.")).toBeVisible();
  await field(dialog, "Status").selectOption("Abandoned");
  await expect(dialog.getByText(/Steam suggests/)).toHaveCount(0);
  await save(dialog);
  expect((await saved(page)).entry).toMatchObject({ status: "Abandoned", playtimeForeverMin: 1500 });
});

test("the Steam app ID is saved with Save, and playtime found for another number is not", async ({ page }) => {
  let dialog = await openEditor(page);
  await lookUp(dialog, "Steam playtime");
  await expect(status(dialog)).toHaveText(/25 h/);
  await field(dialog, "Steam app ID or store address").fill("Portal 2");
  await expect(status(dialog)).toHaveText(/changed/);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(status(dialog)).toHaveText("Enter a Steam app ID or the address of a Steam store page.");
  await field(dialog, "Steam app ID or store address").fill("https://store.steampowered.com/app/620/Portal_2/");
  await save(dialog);
  expect(await saved(page)).toEqual({ entry: { status: "Backlog" }, game: { appid: 620 } });

  // The look-ups ask about the number in the field.
  dialog = await reopen(page);
  await lookUp(dialog, "Steam playtime");
  await expect(status(dialog)).toHaveText(/Steam has no playtime for this game/);
  await field(dialog, "Steam app ID or store address").fill("1145360");
  await lookUp(dialog, "Steam playtime");
  await expect(status(dialog)).toHaveText(/25 h/);
});

for (const when of ["before", "during"]) {
  test(`changing only the status keeps what a look-up found ${when} the open window`, async ({ page }) => {
    let dialog = await openEditor(page);
    if (when === "before") await dialog.getByRole("button", { name: "Cancel" }).click();
    await page.evaluate(async () => {
      const { getEnrichmentRunner } = await import(/* @vite-ignore */ "/src/state/enrichmentRunner.ts" as string);
      const runner = getEnrichmentRunner();
      await runner.start([{ id: "e", identityId: "g", title: "Hades", appid: 1145360 }]);
      while (!runner.getSnapshot().finished) await new Promise((done) => setTimeout(done, 50));
    });
    if (when === "before") {
      dialog = await reopen(page);
      await expect(field(dialog, "Hours to beat")).toHaveValue("23.1");
      await expect(field(dialog, "Currency")).toHaveValue("USD");
    }
    const found = { ttbMedianMainH: 23.1, ttbSource: "hltb-local", mcScore: 93, criticScoreSource: "metacritic" };
    const { entry, game } = await saved(page);
    expect(entry).toMatchObject({ status: "Backlog", price: 6.24, currencyCode: "USD" });
    expect(game).toMatchObject(found);
    await field(dialog, "Status").selectOption("Playing");
    await save(dialog);
    const after = await saved(page);
    expect(after.entry).toEqual({ ...entry, status: "Playing" });
    expect(after.game).toMatchObject(found);
    await page.getByRole("button", { name: "Covers", exact: true }).click();
    for (const fact of ["23.1 h to beat", "Metacritic 93"]) {
      await expect(page.getByRole("article").getByText(fact, { exact: true })).toBeVisible();
    }
    const details = await hoursInDetails(page, "Hades");
    await expect(details.getByText("23.1 h to beat", { exact: true })).toBeVisible();
    await expect(details.locator("dl > div").filter({ hasText: "You paid" }).locator("dd")).toHaveText("$6.24");
  });
}

test("two critic scores live side by side, and Save without a change saves nothing", async ({ page }) => {
  const both = { mcScore: 77, ocScore: 80, criticScoreSource: "metacritic" };
  let dialog = await openEditor(page, { game: both });
  const before = await saved(page);
  await save(dialog);
  expect(await saved(page)).toEqual(before);

  dialog = await reopen(page);
  await field(dialog, "OpenCritic score").fill("88");
  await field(dialog, "Hours to beat").fill("5");
  await field(dialog, "Hours to beat").fill("");
  await save(dialog);
  expect(await saved(page)).toEqual({ entry: { status: "Backlog", ocScore: 88 }, game: { ...before.game, ocScore: 88 } });
  await page.getByRole("button", { name: "Covers", exact: true }).click();
  await expect(page.getByRole("article").getByText("Metacritic 77", { exact: true })).toBeVisible();
});

test("a RAWG score nobody touched keeps its source", async ({ page }) => {
  const dialog = await openEditor(page, { game: { ocScore: 66, criticScoreSource: "rawg" } });
  await field(dialog, "Hours to beat").fill("5");
  await save(dialog);
  expect((await saved(page)).game).toMatchObject({ ocScore: 66, criticScoreSource: "rawg", ttbMedianMainH: 5, ttbSource: "manual" });
});

const UNREACHED = { throws: "error sending request for url (https://example.com/?key=made-up)" };
const REFUSED = { throws: { code: "source_refused", provider: "hltb", message: "HowLongToBeat turned the app away." } };

for (const [name, command, answer, says] of [
  ["HowLongToBeat hours", "hltb_search", REFUSED, "HowLongToBeat refused the request."],
  ["HowLongToBeat hours", "hltb_search", UNREACHED, "HowLongToBeat could not be reached. Try again later."],
  ["HowLongToBeat hours", "hltb_search", { main_median_hours: null }, "HowLongToBeat has no time for this game."],
  ["Steam price", "get_steam_price_try", UNREACHED, "Steam could not be reached. Try again later."],
  ["Steam price", "get_steam_price_try", null, "Steam has no price for this game."],
  ["Steam playtime", "steam_get_owned_games", UNREACHED, "Steam could not be reached. Try again later."],
  ["OpenCritic score", "get_opencritic_score", UNREACHED, "OpenCritic could not be reached. Try again later."],
  ["OpenCritic score", "get_opencritic_score", { throws: "OpenCritic HTTP 401 Unauthorized" }, "OpenCritic refused the request. Check your key in Settings."],
] as const) {
  test(`${name} says: ${says}`, async ({ page }) => {
    const dialog = await openEditor(page, { title: "Zzyx Nowhere" }, { [command]: answer });
    await lookUp(dialog, name);
    await expect(status(dialog)).toHaveText(says);
  });
}

/** Changes the database behind the page's back, as a second tab does. */
const elsewhere = (page: Page, entry: object | null) =>
  page.evaluate(async (entry) => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    if (entry) await db.library.update("e", entry);
    else await db.library.delete("e");
  }, entry);

const useIt = (dialog: Locator) => dialog.getByRole("button", { name: "Use it" });

for (const button of ["Save", "Cancel"]) {
  test(`a game deleted elsewhere leaves the list after ${button}, and nothing is written`, async ({ page }) => {
    const dialog = await openEditor(page, FILLED);
    await elsewhere(page, null);
    const before = await everything(page);
    await lookUp(dialog, "Steam playtime");
    await expect(status(dialog)).toHaveText(/25 h/);
    await field(dialog, "Hours to beat").fill("40");
    await dialog.getByRole("button", { name: button, exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: "Hades", exact: true })).toHaveCount(0);
    const said = page.getByText("Hades is no longer in your library, so nothing was saved.");
    await expect(said).toHaveCount(button === "Save" ? 1 : 0);
    expect(await everything(page)).toEqual(before);
  });
}

test("a currency picked alone goes with the price another tab saved, and a typed price is saved as shown", async ({ page }) => {
  const price = async () => {
    const { entry } = await saved(page);
    return [entry.price, entry.currencyCode];
  };
  let dialog = await openEditor(page, FILLED);
  await elsewhere(page, { price: 20 });
  await field(dialog, "Currency").selectOption("TRY");
  await save(dialog);
  expect(await price()).toEqual([20, "TRY"]);

  await elsewhere(page, { price: 12.5, currencyCode: "EUR" });
  dialog = await reopen(page);
  await expect(field(dialog, "Currency")).toHaveValue("EUR");
  await elsewhere(page, { price: 20, currencyCode: "TRY" });
  await field(dialog, "Price you paid").fill("9");
  await save(dialog);
  expect(await price()).toEqual([9, "EUR"]);

  // Steam's price is taken with its currency, also when that is the one the window opened with.
  await elsewhere(page, { price: 12.5, currencyCode: "USD" });
  dialog = await reopen(page);
  await expect(field(dialog, "Currency")).toHaveValue("USD");
  await elsewhere(page, { price: 20, currencyCode: "TRY" });
  await lookUp(dialog, "Steam price");
  await useIt(dialog).click();
  await save(dialog);
  expect(await price()).toEqual([6.24, "USD"]);

  dialog = await reopen(page);
  await field(dialog, "Price you paid").fill("");
  await save(dialog);
  expect(await price()).toEqual([undefined, undefined]);
});

test("Steam's price beside a chosen currency does not say that the price was filled in", async ({ page }) => {
  const dialog = await openEditor(page);
  await field(dialog, "Currency").selectOption("TRY");
  await lookUp(dialog, "Steam price");
  await expect(status(dialog)).toHaveText(
    "You chose a currency, so Steam's price stands below the empty price field. Press “Use it” to take it with its own currency.",
  );
  await expect(field(dialog, "Price you paid")).toHaveValue("");
  await expect(field(dialog, "Currency")).toHaveValue("TRY");
  await useIt(dialog).click();
  await expect(field(dialog, "Price you paid")).toHaveValue("6.24");
  await expect(field(dialog, "Currency")).toHaveValue("USD");
});

test("another Steam app ID drops everything found with the old one, and keeps what was typed", async ({ page }) => {
  const dialog = await openEditor(page, FILLED);
  const appid = field(dialog, "Steam app ID or store address");
  const dropped = (what: string) =>
    expect(status(dialog)).toHaveText(`You changed the Steam app ID, so nothing found with the old one is kept. Dropped: ${what}.`);
  await field(dialog, "Hours to beat").fill("40");
  await field(dialog, "Price you paid").fill("3");
  for (const take of [true, false]) {
    await appid.fill("1145360");
    await lookUp(dialog, "Steam price");
    await expect(dialog.getByText("Steam says $6.24.")).toBeVisible();
    if (take) await useIt(dialog).click();
    await lookUp(dialog, "Steam playtime");
    await expect(dialog.getByText("Steam suggests Playing.")).toBeVisible();
    if (take) await useIt(dialog).click();
    await expect(field(dialog, "Price you paid")).toHaveValue(take ? "6.24" : "3");
    await expect(field(dialog, "Status")).toHaveValue(take ? "Playing" : "Backlog");

    // The address of the same game is no other number.
    await appid.fill("https://store.steampowered.com/app/1145360/Hades/");
    await expect(field(dialog, "Price you paid")).toHaveValue(take ? "6.24" : "3");
    await appid.fill("620");
    await dropped("price, playtime, status");
    await expect(useIt(dialog)).toHaveCount(0);
    for (const [label, value] of Object.entries({ Status: "Backlog", "Price you paid": "3", Currency: "EUR", "Hours to beat": "40" })) {
      await expect(field(dialog, label), label).toHaveValue(value);
    }
  }
  await save(dialog);
  const { entry, game } = await saved(page);
  expect(entry).toEqual({ ...FILLED.entry, status: "Backlog", price: 3, ttbMedianMainH: 40 });
  expect(game).toEqual({ ...FILLED.game, ttbMedianMainH: 40, appid: 620 });

  // An empty field is empty again.
  const again = await reopen(page);
  await field(again, "Price you paid").fill("");
  await field(again, "Currency").selectOption("");
  await lookUp(again, "Steam price");
  await expect(field(again, "Price you paid")).toHaveValue("6.24");
  await field(again, "Steam app ID or store address").fill("1145360");
  await dropped("price");
  await expect(field(again, "Price you paid")).toHaveValue("");
});

test("the window says when playtime from before is no longer kept", async ({ page }) => {
  const dialog = await openEditor(page);
  const appid = field(dialog, "Steam app ID or store address");
  await lookUp(dialog, "Steam playtime");
  await expect(status(dialog)).toHaveText(/25 h/);
  await appid.fill("620");
  await appid.fill("1145360");
  await expect(status(dialog)).toHaveText(
    "You changed the Steam app ID, so nothing found with the old one is kept. Dropped: playtime, status.",
  );

  await lookUp(dialog, "Steam playtime");
  await useIt(dialog).click();
  await page.evaluate(() => {
    const { __TAURI_INTERNALS__: desktop } = window as any;
    const { invoke } = desktop;
    desktop.invoke = async (command: string) => {
      if (command === "steam_get_owned_games") throw "error sending request";
      return invoke(command);
    };
  });
  await lookUp(dialog, "Steam playtime");
  await expect(status(dialog)).toHaveText(
    "Steam could not be reached. Try again later. What Steam said before is no longer kept: playtime, status.",
  );
  await expect(field(dialog, "Status")).toHaveValue("Backlog");
  await save(dialog);
  expect((await saved(page)).entry).toEqual({ status: "Backlog" });
  expect((await dumpStores(page)).steamOwned).toEqual([]);
});

test("in the browser the focus moves on after taking the cover", async ({ page }) => {
  await openEditor(page, { game: { igdbCoverId: "co1" } });
  await page.addInitScript(() => Reflect.deleteProperty(window, "__TAURI_INTERNALS__"));
  await page.reload();
  const dialog = await reopen(page);
  await expect(dialog.getByRole("button", { name: "OpenCritic score (desktop app only)" })).toBeDisabled();
  await lookUp(dialog, "IGDB data");
  await useIt(dialog).click();
  await expect(useIt(dialog)).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Metacritic score", exact: true })).toBeFocused();
});

test("an offer goes when the source has no time any more", async ({ page }) => {
  const dialog = await openEditor(page, { ...FILLED, title: "Zzyx Nowhere" });
  await lookUp(dialog, "HowLongToBeat hours");
  await expect(dialog.getByText("HowLongToBeat says 9.", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const { __TAURI_INTERNALS__: desktop } = window as any;
    desktop.invoke = async () => ({ main_median_hours: null });
  });
  await lookUp(dialog, "HowLongToBeat hours");
  await expect(status(dialog)).toHaveText("HowLongToBeat has no time for this game.");
  await expect(useIt(dialog)).toHaveCount(0);
});

// "1869" has 0 hours in the list that comes with the app. The other game has them on the website.
for (const [title, hours] of [["1869", null], ["Zzyx Nowhere", 0]] as const) {
  for (const [kind, game] of [["an empty", {}], ["a filled", FILLED]] as const) {
    test(`0 hours for ${title} are no time to beat for ${kind} game`, async ({ page }) => {
      const dialog = await openEditor(page, { ...game, title }, { hltb_search: { main_median_hours: hours, source: "hltb" } });
      await lookUp(dialog, "HowLongToBeat hours");
      await expect(status(dialog)).toHaveText("HowLongToBeat has no time for this game.");
      await expect(field(dialog, "Hours to beat")).toHaveValue(kind === "a filled" ? "33" : "");
      await expect(useIt(dialog)).toHaveCount(0);
    });
  }
}

type Pair = [price: number, currency: string] | null;

/** The price and currency as the form shows them, or as they are saved. Without a price there is no pair. */
const shownPair = async (dialog: Locator): Promise<Pair> => {
  const price = await field(dialog, "Price you paid").inputValue();
  return price === "" ? null : [Number(price), await field(dialog, "Currency").inputValue()];
};
const savedPair = async (page: Page): Promise<Pair> => {
  const { price, currencyCode } = (await saved(page)).entry;
  return price == null ? null : [price as number, (currencyCode as string) ?? ""];
};

const typePrice = (dialog: Locator, price: string) => field(dialog, "Price you paid").fill(price);
const pickCurrency = (dialog: Locator, code: string) => field(dialog, "Currency").selectOption(code);
const changeAppId = (dialog: Locator, appid = "620") => field(dialog, "Steam app ID or store address").fill(appid);
const DROPPED_PRICE = "You changed the Steam app ID, so nothing found with the old one is kept. Dropped: price.";

/** Steam's price goes into an empty field, and beside a filled one it is taken. */
async function takeSteams(dialog: Locator) {
  await lookUp(dialog, "Steam price");
  await expect(status(dialog)).toHaveText(/Press (Save|“Use it”)/);
  if (await useIt(dialog).count()) await useIt(dialog).click();
  await expect(field(dialog, "Price you paid")).toHaveValue("6.24");
}

for (const [kind, game] of [["with a price", FILLED], ["without a price", {}]] as const) {
  test(`a price typed over Steam's keeps its currency when the app ID changes, for a game ${kind}`, async ({ page }) => {
    const dialog = await openEditor(page, game);
    await takeSteams(dialog);
    await typePrice(dialog, "10");
    await changeAppId(dialog);
    expect(await shownPair(dialog)).toEqual([10, "USD"]);
    await expect(dialog.getByText(/Dropped/)).toHaveCount(0);
    await save(dialog);
    expect(await savedPair(page)).toEqual([10, "USD"]);
  });
}

test("the old price typed over Steam's is saved as the form shows it, whatever another tab saved", async ({ page }) => {
  const dialog = await openEditor(page, FILLED);
  await takeSteams(dialog);
  await typePrice(dialog, "12.5");
  await elsewhere(page, { price: 20, currencyCode: "TRY" });
  await save(dialog);
  expect(await savedPair(page)).toEqual([12.5, "USD"]);
});

for (const [kind, game] of [["with a price", FILLED], ["without a price", {}]] as const) {
  test(`a currency that came from Steam is not called chosen, for a game ${kind}`, async ({ page }) => {
    const dialog = await openEditor(page, game);
    await takeSteams(dialog);
    await typePrice(dialog, "");
    await lookUp(dialog, "Steam price");
    await expect(status(dialog)).toHaveText("Price you paid filled in. Press Save to keep it.");
    expect(await shownPair(dialog)).toEqual([6.24, "USD"]);
  });
}

test("a price the person typed is not named as dropped, although Steam says the same", async ({ page }) => {
  const dialog = await openEditor(page, FILLED);
  await lookUp(dialog, "Steam price");
  await expect(useIt(dialog)).toBeVisible();
  await typePrice(dialog, "6.24");
  await pickCurrency(dialog, "USD");
  await expect(useIt(dialog)).toHaveCount(0);
  const said = await status(dialog).innerText();
  await changeAppId(dialog);
  await expect(status(dialog)).toHaveText(said);
  expect(await shownPair(dialog)).toEqual([6.24, "USD"]);
});

for (const [name, late, answers] of [
  ["Steam playtime", "The Steam app ID changed before Steam answered. Look it up again.", {}],
  ["Steam playtime", "Steam could not be reached. Try again later.", { steam_get_owned_games: UNREACHED }],
  ["OpenCritic score", "OpenCritic score filled in. Press Save to keep it.", {}],
] as const) {
  test(`what was dropped is still told when an answer comes later: ${late}`, async ({ page }) => {
    const dialog = await openEditor(page, FILLED, answers);
    await takeSteams(dialog);
    await page.evaluate(() => Object.assign(window, { __hold: true }));
    await lookUp(dialog, name);
    await changeAppId(dialog);
    await expect(status(dialog)).toHaveText(DROPPED_PRICE);
    await page.evaluate(() => Object.assign(window, { __hold: false }));
    await expect(status(dialog)).toHaveText(`${DROPPED_PRICE} ${late}`);
    expect(await shownPair(dialog)).toEqual([12.5, "EUR"]);
  });
}

const STARTS: Record<string, Pair> = { "no price": null, "12.50 EUR": [12.5, "EUR"], "12.50 without a currency": [12.5, ""] };

const HERE: Record<string, (dialog: Locator, start: Pair) => Promise<unknown>> = {
  nothing: async () => undefined,
  "type a price": (dialog) => typePrice(dialog, "10"),
  "pick a currency": (dialog) => pickCurrency(dialog, "GBP"),
  "type a price and pick a currency": async (dialog) => {
    await typePrice(dialog, "10");
    await pickCurrency(dialog, "GBP");
  },
  "empty the price": (dialog) => typePrice(dialog, ""),
  "take Steam's": takeSteams,
  "take Steam's and type over it": async (dialog) => {
    await takeSteams(dialog);
    await typePrice(dialog, "10");
  },
  "take Steam's and type the old price back": async (dialog, start) => {
    await takeSteams(dialog);
    await typePrice(dialog, start ? String(start[0]) : "");
  },
};

const OTHER_TAB: Record<string, object | null> = {
  nothing: null,
  "a new price": { price: 20 },
  "a new currency": { currencyCode: "TRY" },
  "a new price and currency": { price: 20, currencyCode: "TRY" },
  "no price any more": { price: null, currencyCode: null },
};

for (const [startName, start] of Object.entries(STARTS)) {
  for (const newAppId of [false, true]) {
    test(`price mixes from ${startName}${newAppId ? ", with another app ID" : ""}: saved is what the form or the other tab shows`, async ({ page }) => {
      test.setTimeout(180_000);
      const dialog = await openEditor(page);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      /** Sets these fields and takes the empty ones away. */
      const write = (fields: object) =>
        page.evaluate(async (fields) => {
          const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
          const entries = Object.entries(fields).map(([key, value]) => [key, value ?? undefined]);
          await db.library.update("e", Object.fromEntries(entries));
          await db.identities.update("g", { appid: 1145360 });
        }, fields);

      for (const [here, act] of Object.entries(HERE)) {
        for (const [other, fields] of Object.entries(OTHER_TAB)) {
          const mix = `here ${here}, other tab ${other}`;
          await write({ price: start?.[0] ?? null, currencyCode: start?.[1] || null });
          await reopen(page);
          await expect(field(dialog, "Steam app ID or store address"), mix).toHaveValue("1145360");
          await expect.poll(() => shownPair(dialog), mix).toEqual(start);
          await act(dialog, start);
          if (newAppId) {
            const before = await shownPair(dialog);
            await changeAppId(dialog);
            // Only Steam's own price goes. Whatever was typed or picked stays as it is.
            expect(await shownPair(dialog), `${mix}, app ID`).toEqual(here === "take Steam's" ? start : before);
          }
          if (fields) await write(fields);
          const form = await shownPair(dialog);
          const elsewhereSaved = await savedPair(page);
          await save(dialog);

          const isTouched = JSON.stringify(form) !== JSON.stringify(start);
          let expected = isTouched ? form : elsewhereSaved;
          // The price was never touched here, so the picked currency goes with the price that is saved now.
          if (isTouched && here === "pick a currency") expected = elsewhereSaved && [elsewhereSaved[0], "GBP"];
          expect(await savedPair(page), mix).toEqual(expected);
        }
      }
    });
  }
}
