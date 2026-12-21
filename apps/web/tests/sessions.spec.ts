import { expect, test, type Page } from "@playwright/test";

// Runs the real page with a stand-in for the desktop side, so it works on any system.
async function openDesktopPage(page: Page) {
  await page.addInitScript(() => {
    const calls: Array<{ cmd: string; args: any }> = [];
    const callbacks: Array<(event: unknown) => void> = [];
    Object.assign(window, {
      __calls: calls,
      __emit: (payload: unknown) => {
        const listener = calls.find((c) => c.cmd === "plugin:event|listen" && c.args.event === "session_ended");
        callbacks[listener!.args.handler]({ event: "session_ended", id: 1, payload });
      },
      __TAURI_INTERNALS__: {
        transformCallback: (callback: (event: unknown) => void) => callbacks.push(callback) - 1,
        invoke: async (cmd: string, args: unknown) => {
          calls.push({ cmd, args });
          return cmd === "sessions_supported_cmd" ? true : null;
        },
      },
    });
  });
  await page.goto("/");
  await waitForListener(page);
}

const waitForListener = (page: Page) =>
  page.waitForFunction(() => (window as any).__calls.some((c: any) => c.args?.event === "session_ended"));

const enableCalls = (page: Page) =>
  page.evaluate(() => (window as any).__calls.filter((c: any) => c.cmd === "sessions_enable_cmd").map((c: any) => c.args.enable));

const bridge = (page: Page, action: string, argument?: unknown) =>
  page.evaluate(
    async ([name, value]) => ((await import("/src/desktop/sessionBridge.ts" as string)) as any)[name as string](value),
    [action, argument] as const,
  );

const stored = (page: Page) =>
  page.evaluate(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const { db } = (await import("/src/db.ts" as string)) as any;
    return (await db.sessions.toArray()).map((row: any) => [row.exe, row.identityId, row.durationMs]);
  });

const play = (page: Page, exe: string, folder: string | null) =>
  page.evaluate(
    ([exe, folder]) =>
      (window as any).__emit({
        exe, folder, startedAtISO: "2025-01-02T10:00:00.000Z", endedAtISO: "2025-01-02T11:00:00.000Z", durationMs: 3_600_000,
      }),
    [exe, folder] as const,
  );

test.beforeEach(async ({ page }) => {
  await openDesktopPage(page);
  await page.evaluate(async () => {
    const { db } = (await import("/src/db.ts" as string)) as any;
    await db.identities.bulkPut([
      { id: "id-hl2", title: "Half-Life 2: Update", platform: "PC" },
      { id: "id-celeste", title: "Celeste", platform: "PC" },
    ]);
    await db.library.bulkPut([
      { id: "li-hl2", identityId: "id-hl2", memberId: "you", status: "Playing", installDir: "Half-Life 2" },
      { id: "li-celeste", identityId: "id-celeste", memberId: "you", status: "Backlog" },
    ]);
  });
});

test("tracking is off until the user turns it on", async ({ page }) => {
  expect(await enableCalls(page)).toEqual([]);
  await play(page, "hl2.exe", "Half-Life 2");
  expect(await stored(page)).toEqual([]);

  await bridge(page, "setSessionsEnabled", true);
  await page.reload();
  await waitForListener(page);
  await expect.poll(() => enableCalls(page)).toEqual([true]);
});

test("only games from the library are stored, and the history can be deleted", async ({ page }) => {
  await bridge(page, "setSessionsEnabled", true);
  await play(page, "hl2.exe", "Half-Life 2");
  await play(page, "Celeste.exe", null);
  await play(page, "winword.exe", null);
  await play(page, "blender.exe", "Blender");
  expect((await stored(page)).sort()).toEqual([
    ["Celeste.exe", "id-celeste", 3_600_000],
    ["hl2.exe", "id-hl2", 3_600_000],
  ]);

  await bridge(page, "deleteSessionHistory");
  expect(await stored(page)).toEqual([]);

  await bridge(page, "setSessionsEnabled", false);
  await play(page, "hl2.exe", "Half-Life 2");
  expect(await stored(page)).toEqual([]);
});
