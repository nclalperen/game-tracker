import { expect, test, type Locator, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";

const GOOD_KEY = "0123456789abcdef4f2a";

/** RAWG's refusal has no CORS header, so the page can't read it. Playwright adds one unless we name another site. */
const refusal = {
  status: 401,
  headers: { "access-control-allow-origin": "https://rawg.io" },
  json: { error: "The API key is not found" },
};

/** Stand in for RAWG: accept one key, refuse the rest, and record what was asked. Its start page needs no key. */
async function mockRawg(page: Page): Promise<string[]> {
  const keys: string[] = [];
  await page.route("https://api.rawg.io/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/") return route.fulfill({ json: {} });
    const key = url.searchParams.get("key") ?? "";
    keys.push(key);
    return key === GOOD_KEY
      ? route.fulfill({ json: { results: [{ id: 1, slug: "one", name: "Found Game" }] } })
      : route.fulfill(refusal);
  });
  return keys;
}

const rawgRow = (page: Page) => page.getByRole("listitem", { name: "RAWG key" });

async function addRawgKey(page: Page, key: string, forget = false) {
  await rawgRow(page).getByRole("button", { name: /add key|replace/i }).click();
  await rawgRow(page).getByLabel("RAWG key", { exact: true }).fill(key);
  if (forget) await rawgRow(page).getByLabel(/forget the key/i).check();
  await rawgRow(page).getByRole("button", { name: "Save and test" }).click();
}

test("in a browser, a RAWG key can be added, used by Explore, and removed", async ({ page }) => {
  const asked = await mockRawg(page);
  await page.goto("/explore");
  await expect(page.getByText(/add your rawg key/i)).toBeVisible();
  await expect(page.getByText("VITE_")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Add a RAWG key" }).getByLabel("RAWG key", { exact: true })).toBeVisible();

  await page.goto("/settings#keys");
  await expect(rawgRow(page)).toContainText("Not added");
  await expect(page.getByRole("listitem", { name: "Steam key" })).toContainText("Desktop app only");
  await addRawgKey(page, GOOD_KEY);
  await expect(rawgRow(page)).toContainText("Added, ends in 4f2a");
  await expect(rawgRow(page)).toContainText("RAWG accepted the key.");

  await page.goto("/explore");
  await expect(page.getByText("Found Game").first()).toBeVisible();
  expect(new Set(asked)).toEqual(new Set([GOOD_KEY]));

  await page.goto("/settings#keys");
  await rawgRow(page).getByRole("button", { name: "Remove" }).click();
  await expect(rawgRow(page)).toContainText("Not added");
  expect((await dumpStores(page)).apiKeys).toEqual([]);
});

test("Explore asks for a missing key and shows the games once it is saved", async ({ page }) => {
  await mockRawg(page);
  await page.goto("/explore");
  await page.getByLabel("RAWG key", { exact: true }).fill(GOOD_KEY);
  await page.getByRole("button", { name: "Save and test" }).click();
  await expect(page.getByText("Found Game").first()).toBeVisible();
  await expect(page.getByLabel("RAWG key", { exact: true })).toHaveCount(0);
});

test("game details open without a key, ask for it, and go on once it is saved", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("https://api.rawg.io/**", (route) => {
    const { pathname } = new URL(route.request().url());
    const game = { id: 1, slug: "hades", name: "Hades", description: "Fight out of hell.", stores: [] };
    return route.fulfill({ json: pathname.endsWith("/games/1") ? game : { results: pathname.endsWith("/games") ? [game] : [] } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Look around with sample games" }).click();
  const game = page.getByRole("article").filter({ has: page.getByRole("button", { name: "Hades", exact: true }) });
  await game.getByRole("button", { name: "Hades", exact: true }).click();
  await expect(game.getByText("You paid")).toBeVisible();
  await expect(game.getByLabel("RAWG key", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await game.getByLabel("RAWG key", { exact: true }).fill(GOOD_KEY);
  await game.getByRole("button", { name: "Save and test" }).click();
  await expect(game.getByText("Fight out of hell.")).toBeVisible({ timeout: 15_000 });
  await expect(game.getByLabel("RAWG key", { exact: true })).toHaveCount(0);
});

const WRONG_KEY = "wrong-key-wrong-key";

/** The form is still there, says the key was refused, and nothing was stored. */
async function expectRefused(page: Page, form: Locator) {
  await expect(form.getByRole("alert")).toContainText("RAWG didn't accept this key, so it was not saved.");
  await expect(form.getByLabel("RAWG key", { exact: true })).toHaveValue(WRONG_KEY);
  expect((await dumpStores(page)).apiKeys).toEqual([]);
  expect(await page.evaluate(() => sessionStorage.getItem("gt.key.rawg"))).toBeNull();
}

test("the stand-in for RAWG refuses like RAWG does: the page can't read it", async ({ page }) => {
  await mockRawg(page);
  await page.goto("/settings#keys");
  const failure = await page.evaluate(() =>
    fetch("https://api.rawg.io/api/games?key=wrong").then(
      (answer) => String(answer.status),
      (error: Error) => error.name,
    ),
  );
  expect(failure).toBe("TypeError");
});

test("a key RAWG refuses is not saved in Settings", async ({ page }) => {
  await mockRawg(page);
  await page.goto("/settings#keys");
  await addRawgKey(page, WRONG_KEY);
  await expectRefused(page, rawgRow(page));
});

test("a key RAWG refuses is not saved in Explore", async ({ page }) => {
  await mockRawg(page);
  await page.goto("/explore");
  const form = page.getByRole("region", { name: "Add a RAWG key" });
  await form.getByLabel("RAWG key", { exact: true }).fill(WRONG_KEY);
  await form.getByRole("button", { name: "Save and test" }).click();
  await expectRefused(page, form);
});

test("a key RAWG refuses is not saved in the game details", async ({ page }) => {
  await mockRawg(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Look around with sample games" }).click();
  await page.getByRole("button", { name: "Hades", exact: true }).click();
  const form = page.getByRole("region", { name: "Add a RAWG key" });
  await form.getByLabel("RAWG key", { exact: true }).fill(WRONG_KEY);
  await form.getByRole("button", { name: "Save and test" }).click();
  await expectRefused(page, form);
});

/** Older versions saved a key without checking it. */
async function saveOldWrongKey(page: Page) {
  await page.evaluate(async (value) => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.apiKeys.put({ name: "rawg", value });
  }, WRONG_KEY);
}

test("Explore names a wrong key saved earlier, and shows the games once it is replaced", async ({ page }) => {
  await mockRawg(page);
  await page.goto("/settings#keys");
  await saveOldWrongKey(page);
  await page.goto("/explore");
  const form = page.getByRole("region", { name: "Replace the RAWG key" });
  await expect(form.getByRole("alert")).toHaveText("RAWG didn't accept the saved key. Add a new one.");
  await expect(page.getByText("Failed to fetch")).toHaveCount(0);
  await form.getByLabel("RAWG key", { exact: true }).fill(GOOD_KEY);
  await form.getByRole("button", { name: "Save and test" }).click();
  await expect(page.getByText("Found Game").first()).toBeVisible();
  await expect(form).toHaveCount(0);
});

for (const cached of [false, true]) {
  test(`game details name a wrong key saved earlier${cached ? ", beside old saved data" : ""}`, async ({ page }) => {
    await mockRawg(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Look around with sample games" }).click();
    await saveOldWrongKey(page);
    if (cached) {
      await page.evaluate(async () => {
        const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
        const updatedAtISO = "2025-01-01T00:00:00.000Z";
        await db.rawgGames.put({ id: 1, slug: "hades", title: "Hades", titleKey: "hades", genres: [], stores: [], updatedAtISO });
      });
    }
    await page.getByRole("button", { name: "Hades", exact: true }).click();
    const form = page.getByRole("region", { name: "Replace the RAWG key" });
    await expect(form.getByRole("alert")).toHaveText("RAWG didn't accept the saved key. Add a new one.");
    await expect(form.getByLabel("RAWG key", { exact: true })).toBeVisible();
    await expect(page.getByText("RAWG did not answer")).toHaveCount(0);
  });
}

test("a RAWG failure that isn't about the saved key doesn't blame the key", async ({ page }) => {
  await page.route("https://api.rawg.io/**", (route) => route.abort("internetdisconnected"));
  await page.goto("/settings#keys");
  await saveOldWrongKey(page);
  await page.goto("/explore");
  await expect(page.getByText("Failed to fetch")).toBeVisible();
  await expect(page.getByLabel("RAWG key", { exact: true })).toHaveCount(0);
});

test("on desktop, a key RAWG refuses never reaches the Credential Manager", async ({ page }) => {
  await mockRawg(page);
  await mockDesktop(page);
  await page.goto("/settings#keys");
  await addRawgKey(page, WRONG_KEY);
  await expectRefused(page, rawgRow(page));
  expect(await callsTo(page, "secrets_set")).toEqual([]);
});

for (const [when, answer] of [
  ["RAWG can't be reached", null],
  ["RAWG is broken", 503],
] as const) {
  test(`when ${when}, a key is not called wrong`, async ({ page }) => {
    await page.route("https://api.rawg.io/**", (route) =>
      answer ? route.fulfill({ ...refusal, status: answer }) : route.abort("internetdisconnected"),
    );
    await page.goto("/settings#keys");
    await addRawgKey(page, GOOD_KEY);
    await expect(rawgRow(page)).toContainText("could not be checked with RAWG just now");
  });
}

test("a key to forget never reaches the database, and is gone in a new tab", async ({ page, context }) => {
  await mockRawg(page);
  await page.goto("/settings#keys");
  await addRawgKey(page, GOOD_KEY, true);
  await expect(rawgRow(page)).toContainText("Added, ends in 4f2a");
  expect((await dumpStores(page)).apiKeys).toEqual([]);
  await page.reload();
  await expect(rawgRow(page)).toContainText("Added, ends in 4f2a");

  const other = await context.newPage();
  await other.goto("/settings#keys");
  await expect(rawgRow(other)).toContainText("Not added");
});

type DesktopKeys = Record<string, string>;

type DesktopOptions = {
  /** Whether this system can record play sessions. Only Windows can. */
  tracking?: boolean;
  ollama?: { running: boolean; models: string[]; model: string | null };
  /** Makes the Credential Manager fail, as it can when Windows blocks it. */
  storeError?: string;
};

/** Stand in for the desktop side. Answers and errors have the shape the real commands use. */
async function mockDesktop(page: Page, keys: DesktopKeys = {}, options: DesktopOptions = {}) {
  await page.addInitScript(([initial, { tracking = true, ollama, storeError }]) => {
    const store: Record<string, string> = JSON.parse(sessionStorage.getItem("mock-keys") ?? JSON.stringify(initial));
    const calls: Array<{ command: string; args: unknown }> = [];
    const checkStore = () => {
      if (storeError) throw storeError;
    };
    const missing = (provider: string, label: string) => ({
      code: "missing_key",
      provider,
      message: `Add your ${label} key in Settings first.`,
    });
    const status = () =>
      Object.fromEntries(
        ["rawg", "steam", "opencritic"].map((name) => [
          name,
          { set: name in store, hint: store[name]?.slice(-4) ?? null, source: name in store ? "store" : null },
        ]),
      );
    const save = () => sessionStorage.setItem("mock-keys", JSON.stringify(store));
    const commands: Record<string, (args: any) => unknown> = {
      secrets_status: () => (checkStore(), status()),
      secrets_set: ({ name, value }) => (checkStore(), (store[name] = value), save(), null),
      secrets_clear: ({ name }) => (checkStore(), delete store[name], save(), null),
      secrets_read: ({ name }) => {
        checkStore();
        if (name !== "rawg") throw `The ${name} key cannot be read back.`;
        if (!store.rawg) throw missing("rawg", "RAWG");
        return store.rawg;
      },
      steam_resolve_vanity: () => {
        if (!store.steam) throw missing("steam", "Steam");
        if (store.steam === "bad-steam-key") {
          throw `HTTP error: HTTP status client error (403 Forbidden) for url (https://api.steampowered.com/x?key=${store.steam}&vanityurl=valve)`;
        }
        return "76561197960287930";
      },
      sessions_supported_cmd: () => tracking,
      sessions_enable_cmd: () => null,
      open_link_cmd: () => null,
      ollama_status: () => ollama ?? { running: false, models: [], model: null },
      ally_write_export: ({ contents }) => contents.length,
      ally_chat_cmd: () => "Finish Hades.",
      hltb_search: () => {
        throw { code: "source_refused", provider: "hltb", message: "HowLongToBeat refused the request." };
      },
      pack_diagnostics_cmd: () => "/tmp/diagnostics.zip",
      steam_get_profile: () => {
        throw `HTTP error: error sending request for url (https://api.steampowered.com/y?key=${store.steam})`;
      },
    };
    Object.assign(window, {
      __mockCalls: calls,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: unknown) => {
          calls.push({ command, args });
          if (command in commands) return commands[command](args);
          if (command.startsWith("plugin:")) return null;
          throw `${command} is not mocked`;
        },
      },
    });
  }, [keys, options] as const);
}

test("on desktop, keys go to the native store and never into the database", async ({ page }) => {
  await mockRawg(page);
  await mockDesktop(page);
  await page.goto("/settings#keys");
  await addRawgKey(page, GOOD_KEY);
  await expect(rawgRow(page)).toContainText("Added, ends in 4f2a");
  await expect(page.getByText(/plain text/)).toHaveCount(0);

  const steam = page.getByRole("listitem", { name: "Steam key" });
  await steam.getByRole("button", { name: "Add key" }).click();
  await steam.getByLabel("Steam key", { exact: true }).fill("bad-steam-key");
  await steam.getByRole("button", { name: "Save and test" }).click();
  await expect(steam.getByRole("alert")).toContainText("Steam didn't accept it");

  const stored = JSON.stringify(await dumpStores(page));
  expect(stored).not.toContain(GOOD_KEY);
  expect(stored).not.toContain("bad-steam-key");
});

test("on desktop, Steam setup starts with the key and never shows it in an error", async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Connect Steam" }).click();
  await expect(page.getByRole("heading", { name: "First, add your Steam key" })).toBeVisible();

  await page.getByLabel("Profile link or Steam ID").fill("someone");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Add your Steam key in Settings");

  await page.getByLabel("Steam key", { exact: true }).fill("secret-steam-key");
  await page.getByRole("button", { name: "Save and test" }).click();
  await expect(page.getByText("Steam accepted the key.")).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Your Steam ID is 76561197960287930.")).toBeVisible();

  await page.getByRole("button", { name: "Check the connection" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByText("secret-steam-key")).toHaveCount(0);

  await page.getByRole("button", { name: "Import my games" }).click();
  await expect(page.getByRole("heading", { name: "Import Library" })).toBeVisible();
});

const callsTo = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      (window as unknown as { __mockCalls: Array<{ command: string; args: any }> }).__mockCalls
        .filter(({ command }) => command === name)
        .map(({ args }) => args),
    name,
  );

test("a diagnostics file leaves out a key quoted in an error", async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/settings#advanced");
  await page.evaluate(async () => {
    const url = "https://api.steampowered.com/x?key=secret-steam-key&steamid=1";
    console.error("Steam failed", new Error(`error for url (${url})`), { url });
    const { appendAllyLog } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await appendAllyLog({ level: "error", msg: `error for url (${url})`, ctx: { url } });
  });
  await page.getByRole("button", { name: "Save diagnostics" }).click();
  await expect(page.getByText("Saved to /tmp/diagnostics.zip.")).toBeVisible();

  const sent = JSON.stringify(await callsTo(page, "pack_diagnostics_cmd"));
  expect(sent).toContain("https://api.steampowered.com/x");
  expect(sent).not.toContain("secret-steam-key");
});

test("without a key, Explore on desktop asks for one", async ({ page }) => {
  await mockRawg(page);
  await mockDesktop(page);
  await page.goto("/settings#keys");
  const failure = await page.evaluate(async () => {
    const { listTrending } = await import(/* @vite-ignore */ "/src/apis/rawg.ts" as string);
    const { isMissingKeyError } = await import(/* @vite-ignore */ "/src/state/apiKeys.ts" as string);
    return listTrending().catch((error: unknown) => isMissingKeyError(error, "rawg"));
  });
  expect(failure).toBe(true);
});

test("when the Credential Manager fails, the reason is shown instead of asking for the key again", async ({ page }) => {
  const reason = "The Windows Credential Manager could not be read: access denied";
  await mockDesktop(page, { rawg: GOOD_KEY }, { storeError: reason });
  await page.goto("/settings#keys");
  await expect(page.getByRole("alert")).toHaveText("The app could not check your saved keys.");
  const failure = await page.evaluate(async () => {
    const { listTrending } = await import(/* @vite-ignore */ "/src/apis/rawg.ts" as string);
    return listTrending().catch((error: Error) => error.message);
  });
  expect(failure).toBe(reason);
});

const tracking = (page: Page) => page.getByRole("checkbox", { name: /record when i play/i });

test("play tracking is off until the user turns it on, and the choice reaches the native side", async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/settings#advanced");
  await expect(tracking(page)).toBeEnabled();
  await expect(tracking(page)).not.toBeChecked();
  expect(await callsTo(page, "sessions_enable_cmd")).toEqual([]);

  await tracking(page).click();
  await expect(page.getByText("Play tracking is on.")).toBeVisible();
  await expect(tracking(page)).toBeChecked();
  expect(await callsTo(page, "sessions_enable_cmd")).toEqual([{ enable: true }]);

  await page.reload();
  await expect(tracking(page)).toBeChecked();
});

test("play tracking can't be turned on where the app can't record", async ({ page }) => {
  await mockDesktop(page, {}, { tracking: false });
  await page.goto("/settings#advanced");
  await expect(page.getByText("Works in the Windows app only.")).toBeVisible();
  await expect(tracking(page)).toBeDisabled();
});

test("the AI page says what Ollama still needs", async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/settings#ai");
  await expect(page.getByText("AI answers need Ollama, a free program from ollama.com.")).toBeVisible();
});

test("the AI page updates its copy of the library and answers a question", async ({ page }) => {
  await mockDesktop(page, {}, { ollama: { running: true, models: ["llama3.1"], model: "llama3.1" } });
  await page.goto("/settings#ai");
  await expect(page.getByText("Ollama is running. llama3.1 answers your questions on this computer.")).toBeVisible();

  await expect(page.getByText("No copy has been made yet.")).toBeVisible();
  await page.getByRole("button", { name: "Update now" }).click();
  await expect(page.getByText("The AI now knows your current library.")).toBeVisible();
  await expect(page.getByText(/Last updated/)).toBeVisible();
  const written = (await callsTo(page, "ally_write_export")).map(({ label, filename }: any) => `${label}/${filename}`);
  expect(written).toEqual(expect.arrayContaining(["my_library/library.json", "my_library/prices.json"]));

  await page.getByLabel("Try a question").fill("What should I play?");
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.getByText("Finish Hades.")).toBeVisible();
});

/** Three games: one with a typed play time, two that no built-in list knows. */
async function addGames(page: Page) {
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    const games = [
      { id: "typed", title: "Portal 2", ttbMedianMainH: 99, ttbSource: "manual" },
      { id: "unknown-1", title: "Zzyx Nowhere One" },
      { id: "unknown-2", title: "Zzyx Nowhere Two" },
    ];
    await db.identities.bulkPut(games.map((game) => ({ platform: "PC", ...game })));
    await db.library.bulkPut(
      games.map(({ id, ttbMedianMainH }) => ({ id, identityId: id, status: "Backlog", ttbMedianMainH })),
    );
  });
}

const playTimes = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    const [library, identities] = await Promise.all([db.library.toArray(), db.identities.toArray()]);
    return [...library, ...identities].map((row: any) => [row.id, row.ttbMedianMainH ?? null]);
  });

const UNCHANGED = [
  ["typed", 99],
  ["unknown-1", null],
  ["unknown-2", null],
];

/** Look up every game the way an import does. Returns what finished and every note on the way. */
async function lookUpAll(page: Page): Promise<{ finished: string[]; notes: string }> {
  return page.evaluate(async () => {
    const { getEnrichmentRunner } = await import(/* @vite-ignore */ "/src/state/enrichmentRunner.ts" as string);
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    const runner = getEnrichmentRunner();
    const notes = new Set<string>();
    runner.subscribe(() => runner.getSnapshot().queue.forEach(({ message }: any) => message && notes.add(message)));
    const games = await db.identities.toArray();
    await runner.start(games.map(({ id, title }: any) => ({ id, identityId: id, title })));
    while (!runner.getSnapshot().finished) await new Promise((done) => setTimeout(done, 100));
    return { finished: runner.getSnapshot().recent.map(({ id }: any) => id).sort(), notes: [...notes].join("\n") };
  });
}

test("when HowLongToBeat refuses, it is asked once and every game still finishes", async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/settings#sources");
  await addGames(page);
  const { finished, notes } = await lookUpAll(page);
  expect(finished).toEqual(["typed", "unknown-1", "unknown-2"]);
  expect(notes).toContain("Queued for fallback sources.");
  expect(notes).not.toContain("refused");
  expect(await callsTo(page, "hltb_search")).toHaveLength(1);
  expect(await playTimes(page)).toEqual([...UNCHANGED, ...UNCHANGED]);
});

test("a source that is switched off is not asked", async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/settings#sources");
  await addGames(page);
  await page.getByRole("checkbox", { name: "HowLongToBeat" }).uncheck();
  await lookUpAll(page);
  expect(await callsTo(page, "hltb_search")).toEqual([]);
});

test("updating every play time keeps the ones the user typed", async ({ page }) => {
  await page.goto("/settings#sources");
  await addGames(page);
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.identities.put({ id: "listed", title: "Portal 2", platform: "PC" });
    await db.library.put({ id: "listed", identityId: "listed", status: "Backlog" });
  });
  await page.getByRole("checkbox", { name: "HowLongToBeat" }).check();
  await page.getByRole("button", { name: "Update play times" }).click();
  await expect(page.getByText("Finished. Updated play times for 1 game.")).toBeVisible();
  const times = Object.fromEntries(await playTimes(page));
  expect(times.typed).toBe(99);
  expect(times.listed).toBeGreaterThan(0);
});

/** A play time from a spreadsheet sits on the entry alone, and a second copy of the game has none. */
async function addImportedTime(page: Page) {
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.identities.put({ id: "game", title: "Portal 2", platform: "PC" });
    await db.library.bulkPut([
      { id: "a-copy", identityId: "game", status: "Backlog" },
      { id: "imported", identityId: "game", status: "Backlog", ttbMedianMainH: 77 },
    ]);
  });
}

const IMPORTED_TIMES = [
  ["a-copy", null],
  ["imported", 77],
  ["game", null],
];

test("updating every play time keeps the ones from a spreadsheet", async ({ page }) => {
  await page.goto("/settings#sources");
  await addImportedTime(page);
  await page.getByRole("checkbox", { name: "HowLongToBeat" }).check();
  await page.getByRole("button", { name: "Update play times" }).click();
  await expect(page.getByText(/^Finished\./)).toBeVisible();
  expect(await playTimes(page)).toEqual(IMPORTED_TIMES);
});

test("the look-up after an import keeps a play time from the spreadsheet", async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/settings#sources");
  await addImportedTime(page);
  await lookUpAll(page);
  expect(await playTimes(page)).toEqual(IMPORTED_TIMES);
});

test("on desktop, a link for a new tab opens in the browser", async ({ page, context }) => {
  await mockDesktop(page);
  await page.goto("/settings#keys");
  for (const [name, url] of [
    ["RAWG", "https://rawg.io/apidocs"],
    ["Steam", "https://steamcommunity.com/dev/apikey"],
  ]) {
    const row = page.getByRole("listitem", { name: `${name} key` });
    await row.getByRole("button", { name: "Add key" }).click();
    await row.getByRole("link", { name: /Get a key/ }).click();
    expect(await callsTo(page, "open_link_cmd")).toContainEqual({ url });
  }
  expect(context.pages()).toHaveLength(1);
});

test("deleting everything on desktop also clears the saved keys", async ({ page }) => {
  await mockDesktop(page, { rawg: GOOD_KEY, steam: "secret-steam-key" });
  await page.goto("/settings#keys");
  await expect(rawgRow(page)).toContainText("ends in 4f2a");
  await page.getByRole("button", { name: "Delete everything" }).click();
  await page.getByLabel(/type DELETE/).fill("DELETE");
  await page.getByRole("dialog").getByRole("button", { name: "Delete everything" }).click();
  await expect(page.getByRole("dialog", { name: "Everything was deleted" })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("mock-keys"))).toBe("{}");
});

test("every Settings section opens on its own address, on desktop and in a browser", async ({ page, browser }) => {
  const desktop = await (await browser.newContext()).newPage();
  await mockDesktop(desktop);
  for (const target of [page, desktop]) {
    const errors: string[] = [];
    target.on("pageerror", (error) => errors.push(error.message));
    for (const [hash, heading] of [
      ["general", "Appearance"],
      ["keys", "Keys"],
      ["steam", "Your Steam account"],
      ["sources", "Where game info comes from"],
      ["ai", "AI"],
      ["advanced", "Play tracking"],
    ]) {
      await target.goto(`/settings#${hash}`);
      await expect(target.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    }
    expect(errors).toEqual([]);
  }
  await desktop.context().close();
});
