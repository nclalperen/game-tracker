import { test, expect, type Page } from "@playwright/test";
import { openSuggestions, type Game } from "./suggestions-library";

const LIBRARY: Game[] = [
  { id: "current", title: "Current Game", status: "Playing", critic: 85, hoursToBeat: 13, playedMinutes: 570, daysAgo: 3 },
  { id: "short", title: "Short Backlog", status: "Backlog", critic: 85, hoursToBeat: 2 },
  { id: "long", title: "Long Backlog", status: "Backlog", critic: 80, hoursToBeat: 60 },
  { id: "beaten", title: "Beaten Classic", status: "Beaten", critic: 98, hoursToBeat: 5 },
  { id: "dropped", title: "Abandoned Epic", status: "Abandoned", critic: 97, hoursToBeat: 5 },
];

const topPick = (page: Page) => page.getByRole("region", { name: "Top pick" });
const others = (page: Page) => page.getByRole("region", { name: "Other good picks" }).getByRole("button");
const plan = (page: Page) => page.getByRole("region", { name: "Finish plan" });
const plans = (page: Page) => page.getByRole("region", { name: "Saved plans" });
const lead = (page: Page, title: string) => topPick(page).getByRole("heading", { name: title });
const leftOut = (page: Page) => page.getByRole("region", { name: "Left out" });

test("suggests a game with a reason in a plain browser, without the network", async ({ page, context }) => {
  const outside: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && !["127.0.0.1", "localhost"].includes(url.hostname)) outside.push(url.href);
  });
  await openSuggestions(page, LIBRARY);
  await expect(topPick(page).getByRole("heading", { name: "Current Game" })).toBeVisible();
  await context.setOffline(true);

  await expect(topPick(page)).toContainText("You played it 3 days ago and have about 3.5 h left: 4 sittings of 1 h, the last one shorter.");
  await expect(others(page)).toHaveCount(2);
  await expect(others(page).nth(0)).toContainText("You haven't started it. It takes about 2 h: 2 sittings of 1 h.");
  await expect(others(page).nth(1)).toContainText("Long Backlog");
  await page.getByRole("button", { name: "2 h", exact: true }).click();
  await expect(topPick(page)).toContainText("2 sittings of 2 h, the last one shorter.");
  await expect(page.getByText("Ask an AI")).toHaveCount(0);
  expect(outside).toEqual([]);
});

test("shows how the pick was scored", async ({ page }) => {
  await openSuggestions(page, LIBRARY);
  await page.getByRole("button", { name: "Why this one?" }).click();
  await expect(topPick(page)).toContainText("Last played 3 days ago");
  await expect(topPick(page)).toContainText(/\d+ out of 100/);
  const points = (await topPick(page).getByRole("listitem").allInnerTexts()).map((text) =>
    Number(/(\d+) \/ \d+/.exec(text)![1]),
  );
  const total = Number(/(\d+) out of 100/.exec(await topPick(page).innerText())![1]);
  expect(points.reduce((sum, value) => sum + value, 0)).toBe(total);
});

test("leaves out finished and abandoned games until asked", async ({ page }) => {
  await openSuggestions(page, LIBRARY);
  await expect(topPick(page)).toBeVisible();
  await expect(topPick(page)).not.toContainText(/Beaten|Abandoned/);
  await expect(others(page).filter({ hasText: /Beaten|Abandoned/ })).toHaveCount(0);
  await expect(leftOut(page)).toContainText("Beaten Classic (finished), Abandoned Epic (abandoned)");

  await page.getByLabel("Include finished").check();
  await expect(others(page).filter({ hasText: "Beaten Classic" })).toContainText("You've finished it before");
  await expect(others(page).filter({ hasText: "Abandoned Epic" })).toHaveCount(0);
});

test("plans long games as many normal sittings", async ({ page }) => {
  await openSuggestions(page, [{ id: "epic", title: "Epic", status: "Playing", hoursToBeat: 100, playedMinutes: 0 }]);
  await expect(plan(page)).toContainText("100 sittings to finish");
  await expect(plan(page).getByRole("listitem")).toHaveCount(5);
  await expect(plan(page).getByRole("listitem").first()).toContainText("1 h");
  await expect(plan(page)).toContainText("Then 95 more of 1 h.");
  await expect(plan(page)).toContainText(/At 3 a week you'd finish around .*, in about 8 months\./);

  await page.getByRole("button", { name: "3 h", exact: true }).click();
  await expect(plan(page)).toContainText("34 sittings to finish");
});

test("plans a very short game as one sitting", async ({ page }) => {
  await openSuggestions(page, [{ id: "tiny", title: "Tiny", status: "Backlog", hoursToBeat: 0.5 }]);
  await expect(plan(page)).toContainText("One sitting to finish");
  await expect(plan(page).getByRole("listitem")).toContainText("30 min");
});

test("puts a game aside and brings it back", async ({ page }) => {
  await openSuggestions(page, LIBRARY);
  await page.getByRole("button", { name: "Not now, show another" }).click();
  await expect(topPick(page).getByRole("heading", { name: "Short Backlog" })).toBeFocused();

  await page.getByRole("link", { name: "Deals" }).click();
  await page.getByRole("link", { name: "Suggestions" }).click();
  await expect(topPick(page).getByRole("heading", { name: "Short Backlog" })).toBeVisible();

  await page.getByRole("button", { name: "Bring back 1 put aside" }).click();
  await expect(topPick(page).getByRole("heading", { name: "Current Game" })).toBeVisible();
});

test("saves a plan, ticks it off and finishes the game", async ({ page }) => {
  await openSuggestions(page, LIBRARY);
  await page.getByRole("button", { name: "Save this plan" }).click();
  await expect(plan(page)).toContainText("0 of 4 sittings done");
  await plan(page).getByLabel("Sitting 1").check();
  await expect(plan(page)).toContainText("1 of 4 sittings done");

  await page.reload();
  await expect(plan(page)).toContainText("1 of 4 sittings done");
  await expect(page.getByRole("button", { name: "Plan saved" })).toBeDisabled();
  for (const n of [2, 3, 4]) {
    await plan(page).getByLabel(`Sitting ${n}`).click();
    await expect(plan(page)).toContainText(`${n} of 4 sittings done`);
  }
  await expect(plan(page)).not.toContainText(/Then .* more/);
  await plan(page).getByLabel("Sitting 4").click();
  await expect(plan(page)).toContainText("3 of 4 sittings done");
  await plan(page).getByLabel("Sitting 4").click();
  await page.getByRole("button", { name: "Mark as finished" }).click();
  await expect(topPick(page).getByRole("heading", { name: "Short Backlog" })).toBeVisible();
  await expect(leftOut(page)).toContainText("Current Game (finished)");
});

test("starts from what the person is playing when only titles are known", async ({ page }) => {
  await openSuggestions(page, [
    { id: "a", title: "Alpha", status: "Owned", acquiredAt: "2015-04-02" },
    { id: "b", title: "Beta", status: "Owned", acquiredAt: "2012-04-02" },
    { id: "c", title: "Gamma", status: "Owned" },
  ]);
  await expect(page.getByText("we only have the names of your 3 games")).toBeVisible();
  await expect(topPick(page)).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Owned longest" }).getByRole("listitem")).toHaveText([
    /Beta.*April 2012/,
    /Alpha.*April 2015/,
  ]);

  await page.getByLabel("Search your library").fill("gam");
  await expect(page.getByRole("button", { name: "Alpha" })).toHaveCount(0);
  await page.getByRole("button", { name: "Gamma" }).click();
  await page.getByRole("button", { name: "Mark as playing" }).click();
  await expect(topPick(page).getByRole("heading", { name: "Gamma" })).toBeVisible();
  await expect(topPick(page)).toContainText("You've started it.");
  await expect(plan(page)).toContainText("No plan yet");
});

test("trusts an install folder, not the installed flag", async ({ page }) => {
  const same = { status: "Backlog", critic: 80, hoursToBeat: 10 };
  await openSuggestions(page, [
    { id: "a", title: "A plain", ...same },
    { id: "b", title: "B flagged", ...same, installed: true },
  ]);
  await expect(topPick(page).getByRole("heading", { name: "A plain" })).toBeVisible();

  await openSuggestions(page, [{ id: "c", title: "C on disk", ...same, installed: true, installPath: "/games/c" }]);
  await expect(topPick(page).getByRole("heading", { name: "C on disk" })).toBeVisible();
  await expect(topPick(page)).toContainText("it's already installed");
});

test("someone else finishing a shared game does not hide mine", async ({ page }) => {
  const shared = { identityId: "shared", title: "Shared Game", critic: 90, hoursToBeat: 8 };
  await openSuggestions(page, [
    { id: "theirs", ...shared, status: "Beaten", memberId: "one" },
    { id: "mine", ...shared, status: "Backlog", memberId: "two" },
  ]);
  await expect(topPick(page).getByRole("heading", { name: "Shared Game" })).toBeVisible();
  await expect(leftOut(page)).not.toContainText("Shared Game");
});

test("explains an empty library and one with nothing left", async ({ page }) => {
  await openSuggestions(page, []);
  await expect(page.getByText("Your library is empty.")).toBeVisible();
  await openSuggestions(page, [{ id: "done", title: "Done", status: "Beaten" }]);
  await expect(page.getByText("There's nothing left to suggest.")).toBeVisible();
});

test("a started plan can be found again after a new time, a reload and Not now", async ({ page }) => {
  await openSuggestions(page, LIBRARY);
  await others(page).filter({ hasText: "Long Backlog" }).click();
  await page.getByRole("button", { name: "Save this plan" }).click();
  await plan(page).getByLabel("Sitting 1").check();
  await expect(plans(page)).toHaveCount(0);

  await page.getByRole("button", { name: "3 h", exact: true }).click();
  await expect(lead(page, "Long Backlog")).toBeVisible();
  await expect(plan(page)).toContainText("Your plan: 1 of 60 sittings done");

  await page.reload();
  await expect(lead(page, "Current Game")).toBeVisible();
  await plans(page).getByRole("button", { name: "Long Backlog 1 of 60 sittings done" }).click();
  await expect(lead(page, "Long Backlog")).toBeFocused();
  await expect(plan(page)).toContainText("Your plan: 1 of 60 sittings done");

  await page.getByRole("button", { name: "Not now, show another" }).click();
  await expect(lead(page, "Current Game")).toBeVisible();
  await plans(page).getByRole("button", { name: /Long Backlog/ }).click();
  await expect(lead(page, "Long Backlog")).toBeVisible();
});

test("the game someone picked stays when the time changes", async ({ page }) => {
  await openSuggestions(page, LIBRARY);
  await others(page).filter({ hasText: "Long Backlog" }).click();
  for (const time of ["30 min", "3 h"]) {
    await page.getByRole("button", { name: time, exact: true }).click();
    await expect(lead(page, "Long Backlog")).toBeVisible();
  }
});

const savedPlan = (id: string, minutes: number[], done = 0) => ({
  identityId: `id-${id}`,
  createdAtISO: "2026-01-05T20:00:00.000Z",
  updatedAtISO: "2026-01-05T20:00:00.000Z",
  doneCount: done,
  steps: minutes.map((value, n) => ({ minutes: value, done: n < done, dateSuggestion: "2026-01-05T20:00:00.000Z" })),
});

test("a plan is reachable for a game that isn't suggested, but not once it is complete", async ({ page }) => {
  await openSuggestions(page, LIBRARY, {
    plans: [savedPlan("dropped", [60, 60], 1), savedPlan("short", [60, 60], 2)],
  });
  await expect(plans(page).getByRole("button")).toHaveCount(1);
  await plans(page).getByRole("button", { name: /Abandoned Epic/ }).click();
  await expect(lead(page, "Abandoned Epic")).toBeVisible();
  await expect(plan(page)).toContainText("Your plan: 1 of 2 sittings done");
});

test("a plan with marathon sittings offers a new one and is not changed by itself", async ({ page }) => {
  await openSuggestions(page, [{ id: "epic", title: "Epic", status: "Playing", hoursToBeat: 103 }], {
    plans: [savedPlan("epic", new Array(12).fill(515))],
  });
  await expect(plan(page)).toContainText("longer than three and a half hours");
  await page.reload();
  await expect(plan(page)).toContainText("0 of 12 sittings done");
  await expect(plan(page).getByRole("listitem").first()).toContainText("8 h 35 min");

  await page.getByRole("button", { name: "Start a new plan from today" }).click();
  await expect(plan(page)).toContainText("0 of 103 sittings done");
  await expect(plan(page)).not.toContainText("longer than three and a half hours");
});

test("a marathon plan offers a new one even when the game's length is unknown", async ({ page }) => {
  await openSuggestions(page, [{ id: "epic", title: "Epic", status: "Playing" }], {
    plans: [savedPlan("epic", [300, 300], 1)],
  });
  await page.getByRole("button", { name: "Start a new plan from today" }).click();
  await expect(plan(page)).toContainText("1 of 6 sittings done");
});

test("a new plan counts the sittings already ticked", async ({ page }) => {
  await openSuggestions(page, [{ id: "g", title: "Fresh", status: "Backlog", hoursToBeat: 3.5 }]);
  await expect(topPick(page)).toContainText("You haven't started it.");
  await page.getByRole("button", { name: "Save this plan" }).click();
  for (const n of [1, 2]) await plan(page).getByLabel(`Sitting ${n}`).check();
  await expect(topPick(page)).toContainText("You've started it and have about 1.5 h left");

  await page.getByRole("button", { name: "30 min", exact: true }).click();
  await page.getByRole("button", { name: "Start a new plan from today" }).click();
  await expect(plan(page)).toContainText("Your plan: 2 of 5 sittings done");
  await page.reload();
  await expect(plan(page)).toContainText("Your plan: 2 of 5 sittings done");
  await expect(topPick(page)).toContainText("You've started it and have about 1.5 h left: 3 sittings of 30 min.");
});

test("a game of unknown length leads only when nothing else is left", async ({ page }) => {
  await openSuggestions(page, [
    { id: "unknown", title: "No Length", status: "Playing", critic: 95, daysAgo: 1 },
    { id: "poor", title: "Known Length", status: "Backlog", critic: 40, hoursToBeat: 90 },
  ]);
  await expect(lead(page, "Known Length")).toBeVisible();
  await page.getByRole("button", { name: "Not now, show another" }).click();
  await expect(lead(page, "No Length")).toBeVisible();
  await expect(plan(page)).toContainText("We don't know how long this game takes, so we can't plan it.");
});

test("no sitting is longer than the time chosen", async ({ page }) => {
  await openSuggestions(page, [{ id: "g", title: "Evening Game", status: "Backlog", hoursToBeat: 3.5 }]);
  await page.getByRole("button", { name: "3 h", exact: true }).click();
  await expect(topPick(page)).toContainText("2 sittings of 3 h, the last one shorter.");
  await expect(plan(page).getByRole("listitem")).toContainText(["3 h", "30 min"]);
});
