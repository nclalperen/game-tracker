import { test, expect, type Page } from "@playwright/test";
import { openSuggestions, type Game } from "./suggestions-library";

const LIBRARY: Game[] = [
  { id: "beaten", title: "Beaten Classic", status: "Beaten", critic: 98, hoursToBeat: 5 },
  { id: "dropped", title: "Abandoned Epic", status: "Abandoned", critic: 97, hoursToBeat: 5 },
  { id: "long", title: "Long Backlog", status: "Backlog", critic: 80, hoursToBeat: 60 },
  { id: "short", title: "Short Backlog", status: "Backlog", critic: 85, hoursToBeat: 2 },
  { id: "current", title: "Current Game", status: "Playing", critic: 85, hoursToBeat: 13, playedMinutes: 570, daysAgo: 3 },
];

/** Opens Suggestions as if in the desktop app, with a stand-in for the AI. */
async function openWithAI(page: Page, games: Game[], ai: { reply?: string; error?: string }) {
  await page.addInitScript((ai) => {
    const w = window as any;
    w.__sent = [];
    w.__TAURI_INTERNALS__ = {
      transformCallback: () => 0,
      invoke: async (command: string, args: any) => {
        if (command !== "ally_chat_cmd") return null;
        w.__sent.push(JSON.parse(args.message));
        if (ai.error) throw new Error(ai.error);
        return ai.reply;
      },
    };
  }, ai);
  await openSuggestions(page, games);
}

async function ask(page: Page) {
  await page.getByText("Ask an AI about your games").click();
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(answers(page).first()).toBeVisible();
}

const answers = (page: Page) => page.getByRole("list", { name: "Answer" }).getByRole("listitem");
const topPick = (page: Page) => page.getByRole("region", { name: "Top pick" });

test("nothing is sent to the AI until the person asks", async ({ page }) => {
  await openWithAI(page, LIBRARY, { reply: "no" });
  await expect(topPick(page)).toContainText("Current Game");
  expect(await page.evaluate(() => (window as any).__sent.length)).toBe(0);
});

test("an unusable AI reply leaves the app's own ranking with reasons", async ({ page }) => {
  await openWithAI(page, LIBRARY, { reply: "Sorry, I had trouble with that." });
  await ask(page);

  await expect(answers(page)).toHaveCount(3);
  await expect(answers(page).nth(0)).toContainText("Current Game");
  await expect(answers(page).nth(0)).toContainText("You played it 3 days ago and have about 3.5 h left: 4 sittings of 1 h, the last one shorter.");
  await expect(answers(page).nth(1)).toContainText("Short Backlog");
  await expect(answers(page).nth(2)).toContainText("Long Backlog");
  await expect(page.getByText("this is the app's own ranking")).toBeVisible();
});

test("having no AI installed is normal: the page and the answer still work", async ({ page }) => {
  await openWithAI(page, LIBRARY, { error: "not installed" });
  await expect(topPick(page)).toContainText("Current Game");

  await ask(page);
  await expect(answers(page)).toHaveCount(3);
  await expect(page.getByText("No AI answered on this computer")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("AI can reorder the picks but not add finished or invented games", async ({ page }) => {
  await openWithAI(page, LIBRARY, {
    reply: JSON.stringify({
      results: [
        { id: "beaten", rank: 1, reason: "A classic" },
        { id: "short", rank: 2, reason: "Done in one evening" },
        { id: "made-up", rank: 3, reason: "Does not exist" },
        { id: "current", rank: 4, reason: "Nearly there" },
      ],
    }),
  });
  await ask(page);

  await expect(answers(page)).toHaveCount(2);
  await expect(answers(page).nth(0)).toContainText("Short Backlog");
  await expect(answers(page).nth(0)).toContainText("Done in one evening");
  await expect(answers(page).nth(1)).toContainText("Current Game");

  await page.getByRole("button", { name: "Show Short Backlog" }).click();
  await expect(topPick(page)).toContainText("Short Backlog");
});

test("AI is offered the best 50 games, whatever their order in the library", async ({ page }) => {
  const filler = Array.from({ length: 120 }, (_, n) => ({
    id: `filler-${String(n).padStart(3, "0")}`,
    title: `Filler ${n}`,
    status: "Backlog",
    critic: 60,
    hoursToBeat: 50,
  }));
  await openWithAI(page, [...filler, ...LIBRARY.map((game) => ({ ...game, id: `z-${game.id}` }))], {
    reply: "no",
  });
  await ask(page);

  const offered: string[] = await page.evaluate(() => (window as any).__sent[0].candidates.map((c: any) => c.id));
  expect(offered).toHaveLength(50);
  expect(offered.slice(0, 2)).toEqual(["z-current", "z-short"]);
  expect(offered).not.toContain("z-beaten");
  expect(offered).not.toContain("z-dropped");
});
