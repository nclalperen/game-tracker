import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";

type SteamGame = { appid: number; name: unknown; playtime_forever_min?: number };

/**
 * Stands in for the desktop side: every game costs 4.99 USD and takes 5 hours. A question about a game
 * waits while its title, its number or "all" is held. What was asked is kept in `asked`.
 */
async function openApp(page: Page, steamAnswer: SteamGame[] | { error: unknown } = []) {
  await page.addInitScript((steamAnswer) => {
    const gates: Record<string, { wait: Promise<void>; open: () => void }> = {};
    const asked: string[] = [];
    const key = (set: boolean) => ({ set, hint: null, source: set ? "store" : null });
    const commands: Record<string, (args: any) => unknown> = {
      secrets_status: () => ({ rawg: key(false), steam: key(true), opencritic: key(false) }),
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
  }, steamAnswer);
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
