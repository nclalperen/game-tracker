import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";

const GOOD_KEY = "0123456789abcdef4f2a";

/** Stand in for RAWG: accept one key, refuse the rest, and record what was asked. */
async function mockRawg(page: Page): Promise<string[]> {
  const keys: string[] = [];
  await page.route("https://api.rawg.io/**", (route) => {
    const key = new URL(route.request().url()).searchParams.get("key") ?? "";
    keys.push(key);
    return key === GOOD_KEY
      ? route.fulfill({ json: { results: [{ id: 1, slug: "one", name: "Found Game" }] } })
      : route.fulfill({ status: 401, json: { error: "Invalid key" } });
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

test("a key RAWG refuses is not saved", async ({ page }) => {
  await mockRawg(page);
  await page.goto("/settings#keys");
  await addRawgKey(page, "wrong-key-wrong-key");
  await expect(page.getByRole("alert")).toContainText("was not saved");
  expect((await dumpStores(page)).apiKeys).toEqual([]);
});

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

/** Stand in for the desktop side, following the agreed secrets_* commands. */
async function mockDesktop(page: Page, keys: DesktopKeys = {}) {
  await page.addInitScript((initial) => {
    const store: Record<string, string> = JSON.parse(sessionStorage.getItem("mock-keys") ?? JSON.stringify(initial));
    const calls: Array<{ command: string; args: unknown }> = [];
    const status = () =>
      Object.fromEntries(
        ["rawg", "steam", "opencritic"].map((name) => [
          name,
          { set: name in store, hint: store[name]?.slice(-4) ?? null, source: name in store ? "store" : null },
        ]),
      );
    const save = () => sessionStorage.setItem("mock-keys", JSON.stringify(store));
    const commands: Record<string, (args: any) => unknown> = {
      secrets_status: status,
      secrets_set: ({ name, value }) => ((store[name] = value), save(), status()),
      secrets_clear: ({ name }) => (delete store[name], save(), status()),
      secrets_read: ({ name }) => {
        if (name !== "rawg") throw "refused";
        return store.rawg ?? null;
      },
      steam_resolve_vanity: () => {
        if (!store.steam) throw { code: "missing_key", provider: "steam" };
        if (store.steam === "bad-steam-key") {
          throw `HTTP error: HTTP status client error (403 Forbidden) for url (https://api.steampowered.com/x?key=${store.steam}&vanityurl=valve)`;
        }
        return "76561197960287930";
      },
      sessions_enable_cmd: () => null,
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
  }, keys);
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

test("play tracking is off until the user turns it on, and the choice reaches the native side", async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/settings#advanced");
  const tracking = page.getByRole("checkbox", { name: /record when i play/i });
  await expect.poll(() => callsTo(page, "sessions_enable_cmd")).toContainEqual({ enable: false });
  await expect(tracking).not.toBeChecked();
  await tracking.click();
  await expect(page.getByText("Play tracking is on.")).toBeVisible();
  await expect(tracking).toBeChecked();
  expect((await callsTo(page, "sessions_enable_cmd")).at(-1)).toEqual({ enable: true });

  await page.reload();
  await expect(tracking).toBeChecked();
  expect(await callsTo(page, "sessions_enable_cmd")).not.toContainEqual({ enable: false });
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
