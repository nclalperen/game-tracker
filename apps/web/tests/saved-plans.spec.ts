import { expect, test, type Page } from "@playwright/test";
import { openSuggestions, savedPlan, type Game } from "./suggestions-library";

const INSIDE: Game = { id: "in", title: "Inside", status: "Backlog", critic: 91, hoursToBeat: 3.5 };
const HADES: Game = { id: "h", title: "Hades", status: "Playing", critic: 93, hoursToBeat: 2, daysAgo: 2 };

const plan = (page: Page) => page.getByRole("region", { name: "Finish plan" });
const plans = (page: Page) => page.getByRole("region", { name: "Saved plans" });
const card = (page: Page, title: string) =>
  page.getByRole("article").filter({ has: page.getByRole("button", { name: title, exact: true }) });

const details = (page: Page, title: string) => page.getByRole("complementary", { name: `${title} details` });

/** Opens a game in the Library and returns its planner. The hours left stand above it, in the details. */
async function openPlanner(page: Page, title: string) {
  await page.goto("/");
  await card(page, title).getByRole("button", { name: title, exact: true }).click();
  await expect(details(page, title).getByRole("heading", { level: 2, name: title })).toBeVisible();
  return plan(page);
}

const hoursLine = (page: Page, title: string, text: string) =>
  expect(details(page, title).getByRole("heading", { name: text, exact: true })).toBeVisible();

/** The saved plans as the database holds them: ticked sittings carry an x. */
const storedPlans = (page: Page) =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("game-tracker");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise<any[]>((resolve, reject) => {
      const request = db.transaction("plans").objectStore("plans").getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return rows.map((row) => [row.identityId, ...row.steps.map((s: any) => `${s.done ? "x" : ""}${s.minutes}`)].join(" "));
  });

test("the plan on screen can be removed, and asks first when sittings are ticked", async ({ page }) => {
  await openSuggestions(page, [INSIDE]);
  await page.getByRole("button", { name: "Save this plan" }).click();
  await plan(page).getByRole("button", { name: "Remove plan" }).click();
  await expect(plan(page).getByRole("heading", { name: "4 sittings to finish" })).toBeFocused();
  expect(await storedPlans(page)).toEqual([]);

  await page.getByRole("button", { name: "Save this plan" }).click();
  await plan(page).getByLabel("Sitting 1").check();
  page.once("dialog", (prompt) => prompt.dismiss());
  await plan(page).getByRole("button", { name: "Remove plan" }).click();
  await expect(plan(page)).toContainText("1 of 4 sittings done");
  page.once("dialog", (prompt) => prompt.accept());
  await plan(page).getByRole("button", { name: "Remove plan" }).click();
  await expect(plan(page)).toContainText("4 sittings to finish");
  await page.reload();
  await expect(plan(page)).toContainText("4 sittings to finish");
  expect(await storedPlans(page)).toEqual([]);
});

test("a plan can be removed from the list of saved plans", async ({ page }) => {
  page.on("dialog", (prompt) => prompt.accept());
  await openSuggestions(page, [HADES, INSIDE], { plans: [savedPlan("in", [60, 60, 60, 30], 1)] });
  await plans(page).getByRole("button", { name: "Remove the plan for Inside" }).click();
  await expect(plans(page)).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Top pick" }).getByRole("heading", { name: "Hades" })).toBeFocused();
  expect(await storedPlans(page)).toEqual([]);
});

test("plans of finished and abandoned games are not listed, unless someone else still plays it", async ({ page }) => {
  const shared = { identityId: "id-shared", title: "Shared Game", hoursToBeat: 4 };
  await openSuggestions(
    page,
    [
      HADES,
      { id: "done", title: "Beaten Game", status: "Beaten", hoursToBeat: 4 },
      { id: "left", title: "Abandoned Game", status: "Abandoned", hoursToBeat: 4 },
      { id: "theirs", ...shared, status: "Beaten", memberId: "one" },
      { id: "mine", ...shared, status: "Backlog", memberId: "two" },
    ],
    { plans: ["done", "left", "shared"].map((id) => savedPlan(id, [60, 60], 1)) },
  );
  await expect(plans(page).getByRole("listitem")).toHaveCount(1);
  await expect(plans(page)).toContainText("Shared Game");
  await page.getByLabel("Include finished").check();
  await page.getByLabel("Include abandoned").check();
  await expect(plans(page).getByRole("listitem")).toHaveCount(1);
});

test("the Library plans with the chosen time, like Suggestions", async ({ page }) => {
  await openSuggestions(page, [INSIDE]);
  await page.getByRole("button", { name: "2 h", exact: true }).click();
  await expect(plan(page)).toContainText("2 sittings to finish");

  const planner = await openPlanner(page, "Inside");
  await expect(planner).toContainText("2 sittings to finish");
  await hoursLine(page, "Inside", "3.5 h to beat");
  await expect(details(page, "Inside")).toContainText("sittings of up to 2 h, the time set on Suggestions");
  await details(page, "Inside").getByRole("button", { name: "Use this plan" }).click();
  await expect(planner).toContainText("0 of 2 sittings done");
  await expect(planner.getByRole("listitem")).toContainText(["2 h", "1 h 30 min"]);
  expect(await storedPlans(page)).toEqual(["id-in 120 90"]);
});

test("the Library counts recorded play sessions", async ({ page }) => {
  const startedAt = new Date().toISOString();
  await openSuggestions(page, [{ ...INSIDE, hoursToBeat: 10 }], {
    sessions: [{ id: "s", identityId: "id-in", startedAt, endedAt: startedAt, durationMs: 3 * 3_600_000 }],
  });
  await expect(plan(page)).toContainText("3 sittings to finish");
  const planner = await openPlanner(page, "Inside");
  await expect(planner).toContainText("3 sittings to finish");
  await hoursLine(page, "Inside", "7 h left");
});

test("the Library counts only open sittings, and a new plan keeps the ticked ones", async ({ page }) => {
  await openSuggestions(page, [INSIDE]);
  const planner = await openPlanner(page, "Inside");
  await details(page, "Inside").getByRole("button", { name: "Use this plan" }).click();
  await planner.getByLabel("Sitting 1").check();
  await expect(planner).toContainText("1 of 4 sittings done");
  await hoursLine(page, "Inside", "2.5 h left");

  await planner.getByRole("button", { name: "Start a new plan" }).click();
  await expect(planner).toContainText("1 of 4 sittings done");
  await hoursLine(page, "Inside", "2.5 h left");
  await expect(planner.getByLabel("Sitting 1")).toBeChecked();
  expect(await storedPlans(page)).toEqual(["id-in x60 60 60 30"]);

  page.once("dialog", (prompt) => prompt.accept());
  await planner.getByRole("button", { name: "Remove plan" }).click();
  await expect(planner).toContainText("4 sittings to finish");
  await hoursLine(page, "Inside", "3.5 h to beat");
  expect(await storedPlans(page)).toEqual([]);
});

test("an open planner follows a change to the game", async ({ page }) => {
  await openSuggestions(page, [INSIDE]);
  const planner = await openPlanner(page, "Inside");
  await expect(planner).toContainText("4 sittings to finish");
  await hoursLine(page, "Inside", "3.5 h to beat");
  await details(page, "Inside").getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Hours to beat", { exact: true }).fill("6");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(planner).toContainText("6 sittings to finish");
  await hoursLine(page, "Inside", "6 h to beat");
});

test("deleting the last copy of a game deletes its plan", async ({ page }) => {
  await openSuggestions(page, [INSIDE, { ...INSIDE, id: "in2", identityId: "id-in", memberId: "two" }, HADES], {
    plans: [savedPlan("in", [60, 60], 1), savedPlan("h", [60, 60])],
  });
  const remove = async () => {
    await openPlanner(page, "Inside");
    await details(page, "Inside").getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Delete game" }).click();
    await page.getByRole("dialog", { name: "Delete Inside?" }).getByRole("button", { name: "Delete" }).click();
    await expect(page.getByText("Inside deleted.")).toBeVisible();
  };
  await remove();
  expect((await storedPlans(page)).length).toBe(2);
  await remove();
  expect(await storedPlans(page)).toEqual(["id-h 60 60"]);
});

test("a tiny leftover is shared with the sitting before it", async ({ page }) => {
  await openSuggestions(page, [{ ...INSIDE, hoursToBeat: 1.01 }]);
  await expect(plan(page).getByRole("listitem")).toContainText(["46 min", "15 min"]);
  await expect(page.getByRole("region", { name: "Top pick" })).toContainText("2 sittings of up to 1 h.");
});

/** One game owned by two people. */
const shared = (id: string, title: string, hoursToBeat: number, one: Partial<Game>, two: Partial<Game>): Game[] =>
  [one, two].map((copy, n) => ({
    id: `${id}${n + 1}`,
    identityId: `id-${id}`,
    memberId: `member-${n + 1}`,
    title,
    hoursToBeat,
    critic: 85,
    status: "Backlog",
    ...copy,
  }));
const ABANDONED_NEAR_THE_END = shared("ab", "Left Behind", 10, { status: "Abandoned", playedMinutes: 540, daysAgo: 5 }, {});
const PAST_ITS_LENGTH = shared(
  "past",
  "Long Played",
  3,
  { status: "Beaten" },
  { status: "Playing", playedMinutes: 390, daysAgo: 100 },
);

/** Checks that neither page plans Long Played. */
async function expectLongPlayedUnplanned(page: Page) {
  await expect(page.getByRole("region", { name: "Top pick" })).toContainText("Long Played");
  await expect(plan(page)).toContainText("No plan yet");

  const planner = await openPlanner(page, "Long Played");
  const setLength = async (hours: string) => {
    await details(page, "Long Played").getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("Hours to beat", { exact: true }).fill(hours);
    await page.getByRole("button", { name: "Save", exact: true }).click();
  };
  // A length that leaves time makes the planner appear, so its absence later means something.
  await setLength("10");
  await expect(planner).toContainText("4 sittings to finish");
  await hoursLine(page, "Long Played", "3.5 h left");
  await setLength("3");
  await expect(planner).toHaveCount(0);
}

test("beside an abandoned copy, the Library plans the copy Suggestions plans", async ({ page }) => {
  await openSuggestions(page, ABANDONED_NEAR_THE_END);
  await expect(plan(page)).toContainText("10 sittings to finish");

  const planner = await openPlanner(page, "Left Behind");
  await expect(planner).toContainText("10 sittings to finish");
  await hoursLine(page, "Left Behind", "10 h to beat");
  await details(page, "Left Behind").getByRole("button", { name: "Use this plan" }).click();
  await expect(planner).toContainText("0 of 10 sittings done");
  await page.goto("/suggestions");
  await expect(plan(page)).toContainText("0 of 10 sittings done");
});

// Two people's copies of a 10 h game, played for a different time.
for (const [name, one, two, hoursLeft] of [
  ["both playing, 1 h and 4 h", { status: "Playing", playedMinutes: 60 }, { status: "Playing", playedMinutes: 240 }, 6],
  ["playing 0 h, backlog 5 h", { status: "Playing", playedMinutes: 0 }, { status: "Backlog", playedMinutes: 300 }, 5],
  ["backlog 0 h, owned 5 h", { status: "Backlog", playedMinutes: 0 }, { status: "Owned", playedMinutes: 300 }, 5],
  ["owned 1 h, backlog 0 h", { status: "Owned", playedMinutes: 60 }, { status: "Backlog", playedMinutes: 0 }, 9],
  ["both backlog, 1 h and 5 h", { status: "Backlog", playedMinutes: 60 }, { status: "Backlog", playedMinutes: 300 }, 5],
] as const) {
  test(`two copies, ${name}: the details show the same hours as the plan and Suggestions`, async ({ page }) => {
    await openSuggestions(page, shared("two", "Two Copies", 10, one, two));
    const topPick = page.getByRole("region", { name: "Top pick" });
    await expect(topPick).toContainText(`about ${hoursLeft} h left`);
    await expect(plan(page)).toContainText(`${hoursLeft} sittings to finish`);

    const planner = await openPlanner(page, "Two Copies");
    await expect(planner).toContainText(`${hoursLeft} sittings to finish`);
    await hoursLine(page, "Two Copies", `${hoursLeft} h left`);
    await expect(details(page, "Two Copies")).toContainText(`${10 - hoursLeft} h of 10 h played`);

    await details(page, "Two Copies").getByRole("button", { name: "Use this plan" }).click();
    await planner.getByLabel("Sitting 1").check();
    await expect(planner).toContainText(`1 of ${hoursLeft} sittings done`);
    await hoursLine(page, "Two Copies", `${hoursLeft - 1} h left`);
    await page.goto("/suggestions");
    await expect(topPick).toContainText(`about ${hoursLeft - 1} h left`);
    await expect(plan(page)).toContainText(`1 of ${hoursLeft} sittings done`);
  });
}

test("play time that only Steam's own table has counts neither in the details nor in the plan", async ({ page }) => {
  const steamid = "76561190000000001";
  await openSuggestions(page, [{ ...INSIDE, hoursToBeat: 10 }], {
    identities: [{ id: "id-in", title: "Inside", platform: "PC", ttbMedianMainH: 10, appid: 77 }],
    settings: [{ key: "steam.myId", value: steamid }],
    steamOwned: [
      { steamid, appid: 77, name: "Inside", playtimeForeverMin: 300, hasVisibleStats: false, lastFetchedISO: new Date().toISOString() },
    ],
  });
  await expect(plan(page)).toContainText("10 sittings to finish");
  const planner = await openPlanner(page, "Inside");
  await expect(planner).toContainText("10 sittings to finish");
  await hoursLine(page, "Inside", "10 h to beat");
  await details(page, "Inside").getByRole("button", { name: "Use this plan" }).click();
  await planner.getByLabel("Sitting 1").check();
  await hoursLine(page, "Inside", "9 h left");
});

test("beside a beaten copy, a game played past its length has no plan in either place", async ({ page }) => {
  await openSuggestions(page, PAST_ITS_LENGTH);
  await expectLongPlayedUnplanned(page);
});

test("someone's wishlist copy doesn't stand in for the copy being played", async ({ page }) => {
  const [, playing] = PAST_ITS_LENGTH;
  const wished: Game = { ...playing, id: "wish", memberId: "three", status: "Wishlist", playedMinutes: 0, daysAgo: undefined };
  await openSuggestions(page, [wished, playing]);
  await expectLongPlayedUnplanned(page);
});

test("Suggestions ranks a mixed library as it did before the Library used the same copy", async ({ page }) => {
  await openSuggestions(
    page,
    [
      INSIDE,
      HADES,
      ...ABANDONED_NEAR_THE_END,
      ...PAST_ITS_LENGTH,
      ...shared("both", "Both Over", 6, { status: "Beaten" }, { status: "Abandoned", playedMinutes: 60, daysAgo: 40 }),
      { id: "beaten", title: "Beaten Game", status: "Beaten", critic: 95, hoursToBeat: 2 },
      { id: "left", title: "Abandoned Game", status: "Abandoned", critic: 70, hoursToBeat: 8, playedMinutes: 120 },
      { id: "probably", title: "Probably Finished", status: "Owned", critic: 80, hoursToBeat: 5, playedMinutes: 400 },
      { id: "wish", title: "Wished For", status: "Wishlist", critic: 99, hoursToBeat: 1 },
      { id: "unknown", title: "Unknown Length", status: "Playing", critic: 88, playedMinutes: 90, daysAgo: 1 },
      { id: "bare", title: "Title Only", status: "Owned" },
      { id: "planned", title: "Planned Game", status: "Backlog", critic: 60, hoursToBeat: 5 },
    ],
    { plans: [savedPlan("planned", [60, 60, 60, 60, 60], 3), savedPlan("ab", [60, 60], 1)] },
  );
  await expect(page.getByRole("region", { name: "Top pick" }).getByRole("heading")).toHaveText("Hades");
  const ranked = await page.evaluate(async () => {
    const { loadPlayLibrary, rankLibrary, withPlans } = await import(/* @vite-ignore */ "/src/ally/playNext.ts" as string);
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    const library = withPlans(await loadPlayLibrary(), await db.plans.toArray());
    return [false, true].map((all) =>
      rankLibrary(library, { now: Date.now(), sittingMinutes: 60, includeFinished: all, includeAbandoned: all }).picks.map(
        (pick: any) => `${pick.id} ${pick.score}`,
      ),
    );
  });
  // Order and scores as they were at c838e44.
  expect(ranked).toEqual([
    ["h 88", "unknown 72", "in 59", "ab2 58", "planned 54", "past2 49", "bare 40"],
    [
      "ab1 88",
      "h 88",
      "unknown 72",
      "both2 68",
      "beaten 67",
      "in 59",
      "past1 57",
      "planned 54",
      "left 51",
      "probably 50",
      "bare 40",
    ],
  ]);
});

test("a finished game with a fully ticked plan is not asked about again", async ({ page }) => {
  await openSuggestions(page, [{ ...INSIDE, status: "Beaten" }], { plans: [savedPlan("in", [60, 60], 2)] });
  await page.getByLabel("Include finished").check();
  await expect(plan(page)).toContainText("2 of 2 sittings done");
  await expect(plan(page)).toContainText("That's the whole plan, and you've finished the game.");
  await expect(plan(page)).not.toContainText("Did you finish the game?");
  await expect(plan(page).getByRole("button", { name: "Mark as finished" })).toHaveCount(0);
  await expect(plan(page).getByRole("button", { name: "Start a new plan from today" })).toBeVisible();
});

test("the Library shows the plan of a finished game too, and it can be removed there", async ({ page }) => {
  page.on("dialog", (prompt) => prompt.accept());
  await openSuggestions(page, [{ ...INSIDE, hoursToBeat: 2 }], { plans: [savedPlan("in", [60, 60], 1)] });
  const planner = await openPlanner(page, "Inside");
  await planner.getByLabel("Sitting 2").check();
  await hoursLine(page, "Inside", "The whole plan is done");
  await planner.getByRole("button", { name: "Mark as finished" }).click();
  await expect(planner).toContainText("That's the whole plan, and you've finished the game.");
  await expect(details(page, "Inside").getByRole("combobox", { name: "Status" })).toHaveValue("Beaten");
  await planner.getByRole("button", { name: "Remove plan" }).click();
  await expect(planner).toHaveCount(0);
  expect(await storedPlans(page)).toEqual([]);
});
