import { expect, test, type Page } from "@playwright/test";
import { openSuggestions, savedPlan, type Game } from "./suggestions-library";

const INSIDE: Game = { id: "in", title: "Inside", status: "Backlog", critic: 91, hoursToBeat: 3.5 };
const HADES: Game = { id: "h", title: "Hades", status: "Playing", critic: 93, hoursToBeat: 2, daysAgo: 2 };

const plan = (page: Page) => page.getByRole("region", { name: "Finish plan" });
const plans = (page: Page) => page.getByRole("region", { name: "Saved plans" });
const card = (page: Page, title: string) =>
  page.getByRole("article").filter({ has: page.getByRole("button", { name: title, exact: true }) });

/** Opens a game in the Library and returns its planner. */
async function openPlanner(page: Page, title: string) {
  await page.goto("/");
  await card(page, title).getByRole("button", { name: title, exact: true }).click();
  await expect(card(page, title).getByText("You paid")).toBeVisible();
  return card(page, title).locator(".details-section").filter({ hasText: "Finish planner" });
}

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
  await expect(planner).toContainText("2 sittings, about 3.5 h in all.");
  await expect(planner).toContainText("sittings of up to 2 h, the time set on Suggestions");
  await planner.getByRole("button", { name: "Build plan" }).click();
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
  await expect(planner).toContainText("3 sittings, about 7 h in all.");
});

test("the Library counts only open sittings, and a new plan keeps the ticked ones", async ({ page }) => {
  await openSuggestions(page, [INSIDE]);
  const planner = await openPlanner(page, "Inside");
  await planner.getByRole("button", { name: "Build plan" }).click();
  await planner.getByLabel("Sitting 1").check();
  await expect(planner).toContainText("1 of 4 sittings done, about 2.5 h left.");

  await planner.getByRole("button", { name: "Start a new plan" }).click();
  await expect(planner).toContainText("1 of 4 sittings done, about 2.5 h left.");
  await expect(planner.getByLabel("Sitting 1")).toBeChecked();
  expect(await storedPlans(page)).toEqual(["id-in x60 60 60 30"]);

  page.once("dialog", (prompt) => prompt.accept());
  await planner.getByRole("button", { name: "Remove plan" }).click();
  await expect(planner).toContainText("4 sittings, about 3.5 h in all.");
  expect(await storedPlans(page)).toEqual([]);
});

test("an open planner follows a change to the game", async ({ page }) => {
  await openSuggestions(page, [INSIDE]);
  const planner = await openPlanner(page, "Inside");
  await expect(planner).toContainText("4 sittings, about 3.5 h in all.");
  await page.getByRole("button", { name: "Edit Inside" }).click();
  await page.getByLabel("Hours to beat", { exact: true }).fill("6");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(planner).toContainText("6 sittings, about 6 h in all.");
});

test("deleting the last copy of a game deletes its plan", async ({ page }) => {
  page.on("dialog", (prompt) => prompt.accept());
  await openSuggestions(page, [INSIDE, { ...INSIDE, id: "in2", identityId: "id-in", memberId: "two" }, HADES], {
    plans: [savedPlan("in", [60, 60], 1), savedPlan("h", [60, 60])],
  });
  await page.goto("/");
  const remove = async () => {
    await page.getByRole("button", { name: "Edit Inside" }).first().click();
    await page.getByRole("button", { name: "Delete game" }).click();
    await expect(page.getByText("Inside deleted.")).toBeVisible();
  };
  await remove();
  expect((await storedPlans(page)).length).toBe(2);
  await page.reload();
  await remove();
  expect(await storedPlans(page)).toEqual(["id-h 60 60"]);
});

test("a tiny leftover is shared with the sitting before it", async ({ page }) => {
  await openSuggestions(page, [{ ...INSIDE, hoursToBeat: 1.01 }]);
  await expect(plan(page).getByRole("listitem")).toContainText(["46 min", "15 min"]);
  await expect(page.getByRole("region", { name: "Top pick" })).toContainText("2 sittings of up to 1 h.");
});
