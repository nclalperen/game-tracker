import { test, expect, type Page } from "@playwright/test";

type Game = {
  id: string;
  title: string;
  status: string;
  hoursToBeat?: number;
  critic?: number;
  playedMinutes?: number;
  daysAgo?: number;
};

const LIBRARY: Game[] = [
  { id: "beaten", title: "Beaten Classic", status: "Beaten", critic: 98, hoursToBeat: 5 },
  { id: "dropped", title: "Abandoned Epic", status: "Abandoned", critic: 97, hoursToBeat: 5 },
  { id: "long", title: "Long Backlog", status: "Backlog", critic: 80, hoursToBeat: 60 },
  { id: "short", title: "Short Backlog", status: "Backlog", critic: 85, hoursToBeat: 2 },
  { id: "current", title: "Current Game", status: "Playing", critic: 85, hoursToBeat: 13, playedMinutes: 570, daysAgo: 3 },
];

/** Opens Suggestions as if in the desktop app, with a stand-in for Ally. */
async function openWithAlly(page: Page, games: Game[], ally: { reply?: string; error?: string }) {
  await page.addInitScript((ally) => {
    const w = window as any;
    w.__sent = [];
    w.__TAURI_INTERNALS__ = {
      transformCallback: () => 0,
      invoke: async (command: string, args: any) => {
        if (command !== "ally_chat_cmd") return null;
        w.__sent.push(JSON.parse(args.message));
        if (ally.error) throw new Error(ally.error);
        return ally.reply;
      },
    };
    window.localStorage.setItem("seeded-v2", "1");
  }, ally);

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
  // The heading can appear before the app has created its database.
  await expect
    .poll(() => page.evaluate(async () => (await indexedDB.databases()).map((info) => info.name)))
    .toContain("game-tracker");
  await page.evaluate(async (games) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("game-tracker");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(["identities", "library"], "readwrite");
    for (const game of games) {
      tx.objectStore("identities").put({
        id: `id-${game.id}`,
        title: game.title,
        platform: "PC",
        ttbMedianMainH: game.hoursToBeat,
        ocScore: game.critic,
      });
      tx.objectStore("library").put({
        id: game.id,
        identityId: `id-${game.id}`,
        memberId: "everyone",
        status: game.status,
        playtimeForeverMin: game.playedMinutes,
        lastPlayedAtISO:
          game.daysAgo == null ? null : new Date(Date.now() - game.daysAgo * 86_400_000).toISOString(),
      });
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, games);
  await page.goto("/suggestions");
  await expect(page.getByRole("article").first()).toBeVisible();
}

const articles = (page: Page) => page.getByRole("article");

test("an unusable AI reply leaves the app's own ranking with reasons", async ({ page }) => {
  await openWithAlly(page, LIBRARY, { reply: "Sorry, I had trouble with that." });

  await expect(articles(page)).toHaveCount(3);
  await expect(articles(page).nth(0)).toContainText("Current Game");
  await expect(articles(page).nth(0)).toContainText("You played it 3 days ago and have about 3.5 h left: 4 sittings of 1 h.");
  await expect(articles(page).nth(1)).toContainText("Short Backlog");
  await expect(articles(page).nth(2)).toContainText("Long Backlog");
  await expect(page.getByText("this is the app's own ranking")).toBeVisible();
});

test("suggestions still work when Ally is not installed", async ({ page }) => {
  await openWithAlly(page, LIBRARY, { error: "Ally sidecar not found" });

  await expect(articles(page)).toHaveCount(3);
  await expect(page.getByText("Ally isn't available")).toBeVisible();
});

test("AI can reorder the picks but not add finished or invented games", async ({ page }) => {
  await openWithAlly(page, LIBRARY, {
    reply: JSON.stringify({
      results: [
        { id: "beaten", rank: 1, reason: "A classic" },
        { id: "short", rank: 2, reason: "Done in one evening" },
        { id: "made-up", rank: 3, reason: "Does not exist" },
        { id: "current", rank: 4, reason: "Nearly there" },
      ],
    }),
  });

  await expect(articles(page)).toHaveCount(2);
  await expect(articles(page).nth(0)).toContainText("Short Backlog");
  await expect(articles(page).nth(0)).toContainText("Done in one evening");
  await expect(articles(page).nth(1)).toContainText("Current Game");
});

test("AI is offered the best 50 games, whatever their order in the library", async ({ page }) => {
  const filler = Array.from({ length: 120 }, (_, n) => ({
    id: `filler-${String(n).padStart(3, "0")}`,
    title: `Filler ${n}`,
    status: "Backlog",
    critic: 60,
    hoursToBeat: 50,
  }));
  await openWithAlly(page, [...filler, ...LIBRARY.map((game) => ({ ...game, id: `z-${game.id}` }))], {
    reply: "no",
  });

  const offered: string[] = await page.evaluate(() => (window as any).__sent[0].candidates.map((c: any) => c.id));
  expect(offered).toHaveLength(50);
  expect(offered.slice(0, 2)).toEqual(["z-current", "z-short"]);
  expect(offered).not.toContain("z-beaten");
  expect(offered).not.toContain("z-dropped");
});
