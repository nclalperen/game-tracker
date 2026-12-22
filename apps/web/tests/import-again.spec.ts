import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";

type SteamGame = { appid: number; name: unknown; playtime_forever_min?: number };

/**
 * Stands in for the desktop side: every game costs 4.99 USD and takes 5 hours, and OpenCritic, if it is on,
 * gives 77. A question about a game waits while its title, its number, "score" with its title, or "all" is
 * held. What was asked is kept in `asked`.
 */
async function openApp(page: Page, steamAnswer: SteamGame[] | { error: unknown } = [], openCritic = false) {
  await page.addInitScript(([steamAnswer, openCritic]) => {
    if (openCritic) localStorage.setItem("oc_enabled", "1");
    const gates: Record<string, { wait: Promise<void>; open: () => void }> = {};
    const asked: string[] = [];
    const key = (set: boolean) => ({ set, hint: null, source: set ? "store" : null });
    const commands: Record<string, (args: any) => unknown> = {
      secrets_status: () => ({ rawg: key(false), steam: key(true), opencritic: key(openCritic) }),
      steam_get_owned_games: () => {
        if (!Array.isArray(steamAnswer)) throw steamAnswer.error;
        return steamAnswer;
      },
      steam_get_recently_played: () => [],
      steam_scan_manifests: () => [],
      get_steam_price_try: async ({ appid }) => {
        asked.push(`price ${appid}`);
        await gates[appid]?.wait;
        return { price: 4.99, currency: "USD" };
      },
      hltb_search: async ({ title }) => {
        asked.push(title);
        await (gates[title] ?? gates.all)?.wait;
        return { main_median_hours: 5, source: "hltb" };
      },
      get_opencritic_score: async ({ title }) => {
        asked.push(`score ${title}`);
        await gates[`score ${title}`]?.wait;
        return 77;
      },
    };
    Object.assign(window, {
      asked,
      hold: (what: string) => {
        let open = () => {};
        const wait = new Promise<void>((resolve) => (open = resolve));
        gates[what] = { wait, open };
      },
      letGo: (what: string) => gates[what].open(),
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: unknown) => {
          if (command in commands) return commands[command](args);
          if (command.startsWith("plugin:")) return null;
          throw `${command} is not mocked`;
        },
      },
    });
  }, [steamAnswer, openCritic] as const);
  await page.goto("/");
  await page.evaluate(async () => {
    const { setSetting } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await setSetting("steam.myId", "76561197960287930");
  });
  await page.goto("/");
}

type Fake = { asked: string[]; hold: (what: string) => void; letGo: (what: string) => void };
const hold = (page: Page, what: string) =>
  page.evaluate((what) => (window as unknown as Fake).hold(what), what);
const letGo = (page: Page, what: string) =>
  page.evaluate((what) => (window as unknown as Fake).letGo(what), what);
const asked = (page: Page) => page.evaluate(() => (window as unknown as Fake).asked);

const dialog = (page: Page) => page.getByRole("dialog");
const button = (page: Page, name: string) => dialog(page).getByRole("button", { name, exact: true });
const step = (page: Page, name: string) => page.getByRole("group", { name, exact: true });
const openWindow = (page: Page) => page.getByRole("button", { name: /^(Choose a file|Import games)$/ }).click();
const fetchSteam = (page: Page) => page.getByTitle("Fetch owned games from Steam").click();

async function reviewFile(page: Page, lines: string[]) {
  await page.locator('input[type="file"][accept=".csv,.json"]').setInputFiles({
    name: "games.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(lines.join("\n")),
  });
  await button(page, "Continue").click();
  await expect(button(page, "Import rows")).toBeVisible();
}

async function importFile(page: Page, lines: string[]) {
  await reviewFile(page, lines);
  await button(page, "Import rows").click();
  await expect(step(page, "Enrich metadata")).toBeVisible();
}

type Saved = { halted: boolean; paused: boolean; queue: { id: string; title: string; status: string }[] };

/** The look-up as it is saved, or undefined when none is unfinished. */
async function savedLookUp(page: Page): Promise<Saved | undefined> {
  const row = (await dumpStores(page)).settings.find(({ key }) => key === "import_enrich_session");
  return row?.value as Saved | undefined;
}
const waiting = async (page: Page) =>
  ((await savedLookUp(page))?.queue ?? [])
    .filter(({ status }) => status !== "done")
    .map(({ title }) => title)
    .sort();

const rowsInReview = (page: Page) =>
  page
    .getByRole("region", { name: "After the import" })
    .locator("tbody tr[data-index]")
    .evaluateAll((rows) => rows.map((row) => row.textContent));

const FIRST = ["Zzyx A", "Zzyx B", "Zzyx C", "Zzyx D", "Zzyx E"];
const SECOND = ["Zzyx E", "Zzyx F", "Zzyx G"];
const BOTH = [...FIRST, "Zzyx F", "Zzyx G"];
const JOINED = 'The games of your last import wait with the others until you press "Resume".';

for (const state of ["running", "paused", "halted", "halted and the app restarted"] as const) {
  test(`a second file is imported while the look-up of the first is ${state}`, async ({ page }) => {
    test.setTimeout(60_000);
    await openApp(page);
    await hold(page, "all");
    await openWindow(page);
    await importFile(page, ["Title,Status", ...FIRST.map((title) => `${title},Backlog`)]);
    await expect.poll(() => waiting(page)).toEqual(FIRST);
    // Three games are looked up at a time. Those go on when the look-up is paused.
    await expect.poll(() => asked(page)).toHaveLength(3);
    if (state === "paused") await button(page, "Pause").click();
    if (state.startsWith("halted")) {
      await button(page, "Halt").click();
      await expect(dialog(page)).toHaveCount(0);
      await expect.poll(async () => (await savedLookUp(page))?.halted).toBe(true);
      if (state !== "halted") await page.reload();
      await openWindow(page);
      await expect(button(page, "Resume")).toBeVisible();
    }

    const before = await savedLookUp(page);
    await button(page, "Start over").click();
    await expect(step(page, "Select source")).toBeVisible();
    expect(await waiting(page)).toEqual(FIRST);
    await importFile(page, ["Title,Status", ...SECOND.map((title) => `${title},Backlog`)]);
    await expect.poll(() => waiting(page)).toEqual(BOTH);
    await expect(page.getByText("7 of 7 rows remaining.")).toBeVisible();

    const after = (await savedLookUp(page))!;
    expect([after.halted, after.paused]).toEqual([before!.halted, before!.paused]);
    const { library } = await dumpStores(page);
    expect(after.queue.map(({ id }) => id).sort()).toEqual(library.map(({ id }) => id).sort());

    await expect(page.getByText(JOINED)).toHaveCount(state === "running" ? 0 : 1);
    if (state !== "running") {
      const count = (await asked(page)).length;
      await page.waitForTimeout(1500); // Time to ask about a game that should wait.
      expect(await asked(page)).toHaveLength(count);
      expect((await savedLookUp(page))?.halted).toBe(state !== "paused");
      await button(page, "Resume").click();
      await expect(page.getByText(JOINED)).toHaveCount(0);
    }
    if (state !== "halted and the app restarted") await letGo(page, "all");
    await expect(page.getByText("No enrichment session active.")).toBeVisible({ timeout: 25_000 });
    expect((await dumpStores(page)).library.map((row) => row.ttbMedianMainH)).toEqual(Array(7).fill(5));
    expect(new Set(await asked(page))).toEqual(new Set(BOTH));
  });
}

test("without the tick the new games wait for a press, and then join the look-up", async ({ page }) => {
  await openApp(page);
  await hold(page, "all");
  await openWindow(page);
  await importFile(page, ["Title", ...FIRST]);
  await button(page, "Start over").click();
  await reviewFile(page, ["Title", ...SECOND]);
  await page.getByLabel("Start desktop enrichment after import").uncheck();
  await button(page, "Import rows").click();
  await expect(page.getByText("2 rows were added. 3 rows are ready for enrichment.")).toBeVisible();
  expect(await waiting(page)).toEqual(FIRST);
  await button(page, "Start enrichment").click();
  await expect.poll(() => waiting(page)).toEqual(BOTH);
});

test("games that get their Steam number from the second import are asked about their price", async ({ page }) => {
  await openApp(page, [
    { appid: 10, name: "Zzyx A" },
    { appid: 20, name: "Zzyx B" },
  ]);
  await hold(page, "Zzyx A");
  await openWindow(page);
  await importFile(page, ["Title", "Zzyx A", "Zzyx B"]);
  // A is being looked up, and B is done.
  await expect.poll(() => waiting(page)).toEqual(["Zzyx A"]);
  await button(page, "Start over").click();
  await fetchSteam(page);
  await button(page, "Import rows").click();
  await expect(step(page, "Enrich metadata")).toBeVisible();
  await expect.poll(() => asked(page)).toContain("price 20");
  expect((await savedLookUp(page))?.queue).toHaveLength(2);
  await letGo(page, "Zzyx A");
  await expect(page.getByText("No enrichment session active.")).toBeVisible({ timeout: 20_000 });
  const { library } = await dumpStores(page);
  expect(library.map(({ price, currencyCode }) => [price, currencyCode])).toEqual([
    [4.99, "USD"],
    [4.99, "USD"],
  ]);
});

const LINK = "https://store.steampowered.com/app/";

test("a price that arrives during the second review waits, and the first press imports", async ({ page }) => {
  await openApp(page);
  for (const appid of ["990010", "990020"]) await hold(page, appid);
  await openWindow(page);
  const games = [`Zzyx A,${LINK}990010,,`, `Zzyx B,${LINK}990020,20,EUR`];
  await importFile(page, ["Title,Link,Price,Currency", ...games]);
  await expect.poll(() => asked(page)).toEqual(expect.arrayContaining(["price 990010", "price 990020"]));

  await button(page, "Start over").click();
  await reviewFile(page, ["Title,Link,Price,Currency", ...games, "Zzyx C,,3,EUR"]);
  await expect(page.getByText("1 game is new, and you already have 2.")).toBeVisible();
  for (const appid of ["990010", "990020"]) await letGo(page, appid);
  await page.waitForTimeout(700); // Time to save a price that should wait.
  const prices = async () => {
    const { identities, library } = await dumpStores(page);
    return Object.fromEntries(
      library.map((row) => [
        identities.find(({ id }) => id === row.identityId)?.title,
        [row.price ?? null, row.currencyCode ?? null],
      ]),
    );
  };
  expect(await prices()).toEqual({ "Zzyx A": [null, null], "Zzyx B": [20, "EUR"] });

  await button(page, "Import rows").click();
  await expect(step(page, "Enrich metadata")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect.poll(prices).toEqual({ "Zzyx A": [4.99, "USD"], "Zzyx B": [20, "EUR"], "Zzyx C": [3, "EUR"] });
});

const STEAM: SteamGame[] = [
  { appid: 10, name: "Hades", playtime_forever_min: 90 },
  { appid: 20, name: "Celeste", playtime_forever_min: 120 },
];

test("Back from a Steam review shows Select source with its Steam button", async ({ page }) => {
  await openApp(page, STEAM);
  await openWindow(page);
  await fetchSteam(page);
  await expect(page.getByText("2 games are new.")).toBeVisible();
  await button(page, "Back").click();
  await expect(step(page, "Select source")).toBeVisible();
  await expect(button(page, "Import from Steam")).toBeEnabled();
  await fetchSteam(page);
  await expect(page.getByText("2 games are new.")).toBeVisible();
});

test("a Steam review stays when the window is closed, and when a look-up ends", async ({ page }) => {
  await openApp(page, STEAM);
  await hold(page, "all");
  await openWindow(page);
  await importFile(page, ["Title", "Zzyx A"]);
  await button(page, "Start over").click();
  await fetchSteam(page);
  await expect(page.getByText("2 games are new.")).toBeVisible();
  const before = await rowsInReview(page);
  expect(before).toHaveLength(2);

  await button(page, "Close").click();
  await expect(dialog(page)).toHaveCount(0);
  await openWindow(page);
  await expect(page.getByText("2 games are new.")).toBeVisible();
  expect(await rowsInReview(page)).toEqual(before);

  await letGo(page, "all");
  await expect.poll(() => savedLookUp(page), { timeout: 20_000 }).toBeUndefined();
  await expect(page.getByText("2 games are new.")).toBeVisible();
  expect(await rowsInReview(page)).toEqual(before);
  await button(page, "Import rows").click();
  await expect(step(page, "Enrich metadata")).toBeVisible();
  expect((await dumpStores(page)).library).toHaveLength(3);
});

for (const [what, answer] of [
  ["a name that is a number", [{ appid: 1, name: 5 }]],
  ["an error without a text", { error: { a: 1 } }],
] as const) {
  test(`Steam's broken answer, ${what}, gives a plain sentence`, async ({ page }) => {
    await openApp(page, answer as SteamGame[] | { error: unknown });
    await openWindow(page);
    await fetchSteam(page);
    await expect(page.getByRole("alert")).toHaveText(
      "The app could not read Steam's answer. Try again in a few minutes.",
    );
  });
}

/** What the app shows of each game: hours to beat, critic score and platform. A game's own come before its entry's. */
async function shown(page: Page) {
  const { identities, library } = await dumpStores(page);
  return Object.fromEntries(
    library.map((row) => {
      const game = identities.find(({ id }) => id === row.identityId)!;
      const score = game.mcScore ?? row.mcScore ?? game.ocScore ?? row.ocScore ?? null;
      return [game.title, [game.ttbMedianMainH ?? row.ttbMedianMainH ?? null, score, game.platform]];
    }),
  );
}

const lookUpEnds = (page: Page) => expect.poll(() => savedLookUp(page), { timeout: 25_000 }).toBeUndefined();

// The app knows hours and a score of these three without asking anybody.
const KNOWN: [string, number][] = [["Hades", 1145360], ["Celeste", 504230], ["Tunic", 553420]];
const COLUMNS = "Title,Link,Status,Main hours,OpenCritic";

for (const values of ["empty fields", "the file's values"] as const) {
  for (const state of ["running", "halted"] as const) {
    test(`hours and scores of the second file stay, with ${values} and a ${state} look-up`, async ({ page }) => {
      test.setTimeout(60_000);
      await openApp(page);
      for (const [, appid] of KNOWN) await hold(page, String(appid));
      await openWindow(page);
      await importFile(page, [COLUMNS, ...KNOWN.map(([title, appid]) => `${title},${LINK}${appid},Backlog,,`)]);
      await expect.poll(() => asked(page)).toHaveLength(3);
      if (state === "halted") {
        await button(page, "Halt").click();
        await openWindow(page);
      }
      await button(page, "Start over").click();
      await reviewFile(page, [COLUMNS, ...KNOWN.map(([title, appid]) => `${title},${LINK}${appid},Playing,99,66`)]);
      if (values === "the file's values") await page.getByLabel("Use the file's values").check();
      for (const [, appid] of KNOWN) await letGo(page, String(appid));
      await page.waitForTimeout(700); // Time for the answers to arrive.
      await button(page, "Import rows").click();
      await expect(step(page, "Enrich metadata")).toBeVisible();
      const given = Object.fromEntries(KNOWN.map(([title]) => [title, [99, 66, "PC"]]));
      if (state === "halted") {
        expect(await shown(page)).toEqual(given);
        await button(page, "Resume").click();
      }
      await lookUpEnds(page);
      expect(await shown(page)).toEqual(given);
    });
  }
}

for (const late of ["Zzyx A", "score Zzyx A"]) {
  for (const when of ["during the review", "after the import"]) {
    test(`an answer to "${late}" ${when} does not replace what the second file gives`, async ({ page }) => {
      await openApp(page, [], true);
      await hold(page, late);
      await openWindow(page);
      await importFile(page, [COLUMNS, "Zzyx A,,Backlog,,"]);
      await expect.poll(() => asked(page), { timeout: 15_000 }).toContain(late);
      await button(page, "Start over").click();
      await reviewFile(page, [COLUMNS, "Zzyx A,,Backlog,12,66"]);
      if (when === "during the review") {
        // What was found before the import is no empty field, so only this lets the file replace it.
        await page.getByLabel("Use the file's values").check();
        await letGo(page, late);
        await page.waitForTimeout(700); // Time to save an answer.
      }
      await button(page, "Import rows").click();
      await expect(step(page, "Enrich metadata")).toBeVisible();
      if (when === "after the import") await letGo(page, late);
      await lookUpEnds(page);
      // By the time the look-up asks for a score it has saved the hours, and those stay without the tick.
      const hours = late === "score Zzyx A" && when === "after the import" ? 5 : 12;
      expect(await shown(page)).toEqual({ "Zzyx A": [hours, 66, "PC"] });
    });
  }
}

for (const given of [false, true]) {
  test(`a platform from the score list waits for the review${given ? ", and one given meanwhile stays" : ""}`, async ({ page }) => {
    let letListGo = () => {};
    const list = new Promise<void>((resolve) => (letListGo = resolve));
    await page.route("**/metacritic.index.json*", async (route) => {
      await list;
      await route.fulfill({ json: { version: 1, index: { "zzyx a|unknown": { score: 91, platform: "switch" } } } });
    });
    await openApp(page);
    await page.evaluate(async () => {
      const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
      await db.identities.put({ id: "game", title: "Zzyx A" });
      await db.library.put({ id: "entry", identityId: "game", status: "Owned", memberId: "everyone" });
    });
    await page.reload();
    await openWindow(page);
    await importFile(page, ["Title", "Zzyx A"]);
    await button(page, "Start over").click();
    await reviewFile(page, ["Title", "Zzyx A"]);
    if (!given) letListGo();
    await page.waitForTimeout(700); // Time to save a platform that should wait.
    expect(await shown(page)).toMatchObject({ "Zzyx A": [null, null, undefined] });
    await button(page, "Import rows").click();
    await expect(step(page, "Enrich metadata")).toBeVisible();
    if (given) {
      await page.evaluate(async () => {
        const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
        await db.identities.update("game", { platform: "Xbox" });
      });
      letListGo();
    }
    await lookUpEnds(page);
    expect(await shown(page)).toEqual({ "Zzyx A": [5, 91, given ? "Xbox" : "Switch"] });
  });
}

const WAITS = "The look-up of your earlier games waits until you leave this review. Then it goes on by itself.";

for (const [width, height] of [
  [1280, 900],
  [375, 667],
]) {
  test(`at ${width} px, a review says that the look-up waits, and nothing moves`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openApp(page);
    await hold(page, "10");
    await hold(page, "20");
    await openWindow(page);
    await importFile(page, ["Title,Link", `Zzyx A,${LINK}10`, `Zzyx B,${LINK}20`]);
    await expect.poll(() => asked(page)).toHaveLength(2);
    await button(page, "Start over").click();
    await reviewFile(page, ["Title", "Zzyx C"]);
    const places = () =>
      dialog(page)
        .locator("button, input, select, label, tbody tr")
        .evaluateAll((all) => all.map((el) => [el.textContent, JSON.stringify(el.getBoundingClientRect())]));
    await expect(page.getByText("1 game is new.")).toBeVisible();
    const before = await places();
    await expect(page.getByText(WAITS)).toBeHidden();
    await letGo(page, "10");
    await letGo(page, "20");
    await expect(page.getByText(WAITS)).toBeVisible();
    expect(await places()).toEqual(before);
    expect((await savedLookUp(page))?.queue).toHaveLength(2);

    await button(page, "Back").click();
    await expect(page.getByText(WAITS)).toHaveCount(0);
    await lookUpEnds(page);
    expect((await dumpStores(page)).library.map(({ price }) => price)).toEqual([4.99, 4.99]);
  });
}

test("a review next to a halted look-up does not say that it goes on by itself", async ({ page }) => {
  await openApp(page);
  await hold(page, "10");
  await openWindow(page);
  await importFile(page, ["Title,Link", `Zzyx A,${LINK}10`]);
  await expect.poll(() => asked(page)).toHaveLength(1);
  await button(page, "Halt").click();
  await openWindow(page);
  await button(page, "Start over").click();
  await reviewFile(page, ["Title", "Zzyx C"]);
  await letGo(page, "10");
  await page.waitForTimeout(500); // Time for the sentence to come.
  await expect(page.getByText(WAITS)).toHaveCount(0);
});

for (const halted of [false, true]) {
  test(`Start over keeps games whose look-up was not started${halted ? ", next to a halted one" : ""}`, async ({ page }) => {
    await openApp(page);
    await hold(page, "all");
    await openWindow(page);
    if (halted) {
      await importFile(page, ["Title", "Zzyx H"]);
      await button(page, "Halt").click();
      await openWindow(page);
      await button(page, "Start over").click();
    }
    const old = halted ? ["Zzyx H"] : [];
    await reviewFile(page, ["Title", "Zzyx A", "Zzyx B"]);
    await page.getByLabel("Start desktop enrichment after import").uncheck();
    await button(page, "Import rows").click();
    await expect(page.getByText("2 newly imported rows are ready for enrichment.")).toBeVisible();
    await button(page, "Start over").click();
    await expect(step(page, "Select source")).toBeVisible();

    // They can be found again, and nothing starts by itself.
    await button(page, "Close").click();
    await openWindow(page);
    await expect(page.getByText("2 newly imported rows are ready for enrichment.")).toBeVisible();
    await expect(button(page, "Start enrichment")).toBeEnabled();
    expect(await waiting(page)).toEqual(old);

    await button(page, "Start over").click();
    await reviewFile(page, ["Title", "Zzyx B", "Zzyx C"]);
    await page.getByLabel("Start desktop enrichment after import").uncheck();
    await button(page, "Import rows").click();
    await expect(page.getByText("3 newly imported rows are ready for enrichment.")).toBeVisible();
    await button(page, "Start over").click();
    await importFile(page, ["Title", "Zzyx C", "Zzyx D"]);
    await expect.poll(() => waiting(page)).toEqual(["Zzyx A", "Zzyx B", "Zzyx C", "Zzyx D", ...old]);
    expect(Boolean((await savedLookUp(page))?.halted)).toBe(halted);
  });
}
