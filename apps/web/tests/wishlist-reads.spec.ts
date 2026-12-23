import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";
import { openEmptyApp, putRows } from "./suggestions-library";

const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

const wish = (appid: number, more: object = {}) => ({
  id: appid, appid, title: `Zzyx ${appid}`, source: "user", platform: "PC", notes: `note ${appid}`, priority: 3,
  addedAtISO: at(-90), saleEndISO: null, currency: "USD", initial: 2000, final: 1500, discountPercent: 25, lastFetchedISO: at(0),
  ...more,
});

/** The list Explore shows, as if RAWG had just answered. */
const explore = (appids: number[]) => ({
  key: "trending:1", page: 1, fetchedAtISO: at(0),
  items: appids.map((appid) => ({
    id: 100 + appid, slug: `z${appid}`, title: `Zzyx ${appid}`, genres: [], platforms: ["PC"],
    stores: [{ id: 1, name: "Steam", url: `https://store.steampowered.com/app/${appid}/` }],
  })),
});

type Watched = { reads: number; broken: boolean };
const watched = (page: Page) => page.evaluate(() => (window as unknown as { __wishlist: Watched }).__wishlist);
const setBroken = (page: Page, broken: boolean) =>
  page.evaluate((broken) => {
    (window as unknown as { __wishlist: Watched }).__wishlist.broken = broken;
    localStorage.setItem("test.broken", broken ? "yes" : "");
  }, broken);

/** Every read of the wishlist in these tabs is counted in the browser's own database functions, and can be made to fail. */
async function start(page: Page, wishlists: object[], listed: number[] = []) {
  const context = page.context();
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  await context.addInitScript(() => {
    const state = { reads: 0, broken: localStorage.getItem("test.broken") === "yes" };
    Object.assign(window, { __wishlist: state });
    const names = ["get", "getAll", "getAllRecords", "getAllKeys", "getKey", "openCursor", "openKeyCursor", "count"];
    for (const { prototype } of [IDBObjectStore, IDBIndex]) {
      const methods = prototype as unknown as Record<string, ((...args: unknown[]) => unknown) | undefined>;
      for (const name of names) {
        const original = methods[name];
        if (!original) continue;
        methods[name] = function (this: IDBObjectStore | IDBIndex, ...args: unknown[]) {
          if ((this instanceof IDBIndex ? this.objectStore : this).name === "wishlists") {
            state.reads++;
            if (state.broken) throw new DOMException("the wishlist is broken", "UnknownError");
          }
          return original.apply(this, args);
        };
      }
    }
  });
  await openEmptyApp(page);
  await putRows(page, { wishlists, rawgLists: [explore(listed)] });
}

const button = (page: Page, appid: number) =>
  page.getByRole("article").filter({ has: page.getByText(`Zzyx ${appid}`, { exact: true }) }).getByRole("button", { name: /ishlist|Saving|On Steam/ });

/** Runs a line with the functions of `db.ts` as `m`, in the given tab. */
const run = (page: Page, code: string) => page.evaluate(`import("/src/db.ts").then(async (m) => { await ${code}; })`);

async function readsIn(page: Page, ms: number, act?: () => Promise<unknown>) {
  const before = (await watched(page)).reads;
  await Promise.all([page.waitForTimeout(ms), act?.()]);
  return (await watched(page)).reads - before;
}

const TWELVE = Array.from({ length: 12 }, (_, index) => index + 1);

test("open Deals and Explore don't read the wishlist while nothing changes", async ({ page }) => {
  test.slow();
  await start(page, TWELVE.map((appid) => wish(appid)), [...TWELVE, 13]);
  // A game of the library, because only its details have fields.
  await putRows(page, {
    identities: [{ id: "g13", title: "Zzyx 13", platform: "PC", appid: 13, rawgId: 113, ttbMedianMainH: 10 }],
    library: [{ id: "g13", identityId: "g13", memberId: "everyone", status: "Owned" }],
  });
  for (const path of ["/deals", "/explore"]) {
    await page.goto(path);
    await expect(page.getByRole("button", { name: "Wishlisted" })).toHaveCount(12);
    await page.waitForTimeout(1000);
    expect(await readsIn(page, 5000), path).toBe(0);
  }
  await page.getByText("Zzyx 13", { exact: true }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Zzyx 13", exact: true })).toBeVisible();
  await page.waitForTimeout(2000);
  expect(await readsIn(page, 5000), "details open").toBe(0);
  const field = page.getByRole("main").locator("input, textarea").first();
  await field.focus();
  expect(await readsIn(page, 5000, () => page.keyboard.type("5555555555", { delay: 300 })), "typing").toBe(0);
  await expect(field).toHaveValue(/5555/);
});

for (const path of ["/deals", "/explore"]) {
  for (const where of ["same", "other"]) {
    test(`${path} follows a change made in the ${where} tab`, async ({ page }) => {
      const rows = [wish(1), wish(2)];
      await start(page, rows, [1, 2, 3]);
      const other = await page.context().newPage();
      await other.goto("/settings");
      await page.goto(path);
      await expect(page.getByRole("button", { name: "Wishlisted" })).toHaveCount(2);
      await page.waitForTimeout(500);

      const follows = async (change: string, labels: Record<number, string>) => {
        const before = (await watched(page)).reads;
        await run(where === "same" ? page : other, change);
        for (const [appid, label] of Object.entries(labels)) {
          await expect(button(page, Number(appid))).toHaveText(label, { timeout: 1000 });
        }
        await page.waitForTimeout(500);
        const reads = (await watched(page)).reads - before;
        expect(reads, change).toBeGreaterThan(0);
        expect(reads, change).toBeLessThanOrEqual(5);
      };
      await follows(`m.removeWishlistItem(1, "user")`, { 1: "Wishlist", 2: "Wishlisted" });
      const added = `m.addWishlistItem({ appid: 3, title: "Zzyx 3" })`;
      if (path === "/deals") {
        await follows(added, { 1: "Wishlist", 2: "Wishlisted" });
        await expect(button(page, 3)).toHaveCount(0);
        await page.getByRole("button", { name: "Refresh deals" }).click();
        await expect(button(page, 3)).toHaveText("Wishlisted");
      } else {
        await follows(added, { 1: "Wishlist", 2: "Wishlisted", 3: "Wishlisted" });
      }
      await follows("m.clearWishlist()", { 2: "Wishlist", 3: "Wishlist" });
      // Without the app's own event, as a restored backup does it.
      await follows(`m.db.wishlists.bulkPut(${JSON.stringify(rows)})`, { 2: "Wishlisted", 3: "Wishlist" });
      expect(await readsIn(page, 1000)).toBe(0);
    });
  }
}

test("a press on the button is followed with few reads, and its label is right at once", async ({ page }) => {
  await start(page, [wish(1), wish(2)], [1, 2]);
  for (const path of ["/deals", "/explore"]) {
    await page.goto(path);
    await expect(button(page, 1)).toHaveText("Wishlisted");
    await page.waitForTimeout(500);
    const before = (await watched(page)).reads;
    // The labels from the press on, as they are drawn.
    const labels = await button(page, 1).evaluate(async (element: HTMLElement) => {
      const seen: string[] = [];
      const observer = new MutationObserver(() => seen.push(element.innerText));
      observer.observe(element, { subtree: true, childList: true, characterData: true });
      element.click();
      await new Promise((resolve) => setTimeout(resolve, 700));
      observer.disconnect();
      return seen;
    });
    expect(labels.at(-1), path).toBe("Wishlist");
    // Including what the page itself reads to take the wish off.
    expect((await watched(page)).reads - before, path).toBeLessThanOrEqual(5);
    if (path === "/deals") expect(new Set(labels)).toEqual(new Set(["Saving...", "Wishlist"]));
    expect(await readsIn(page, 1000, () => button(page, 1).click()), path).toBeLessThanOrEqual(5);
    await expect(button(page, 1)).toHaveText("Wishlisted");
  }
});

test("two Deals tabs put back the same entry, and never over a newer one", async ({ page }) => {
  await start(page, [wish(1), wish(2)]);
  const saved = async () => (await dumpStores(page)).wishlists;
  const before = await saved();
  const other = await page.context().newPage();
  for (const tab of [page, other]) {
    await tab.goto("/deals");
    await expect(tab.getByRole("button", { name: "Wishlisted" })).toHaveCount(2);
  }
  const press = async (tab: Page, label: string) => {
    await button(tab, 1).click();
    for (const each of [page, other]) await expect(button(each, 1)).toHaveText(label, { timeout: 1000 });
  };
  await press(page, "Wishlist");
  await press(other, "Wishlisted");
  expect(await saved()).toEqual(before);

  const buttons = await Promise.all([page, other].map((tab) => button(tab, 1).elementHandle()));
  await Promise.all(
    buttons.map((element) =>
      element?.evaluate(async (element) => {
        for (let presses = 0; presses < 10; presses++) {
          (element as HTMLElement).click();
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
      }),
    ),
  );
  await page.waitForTimeout(1000);
  const rest = (await saved()).filter((item) => item.appid === 1);
  expect(rest).toEqual(rest.length ? [before[0]] : []);
  for (const tab of [page, other]) await expect(button(tab, 1)).toHaveText(rest.length ? "Wishlisted" : "Wishlist");
  expect((await saved()).filter((item) => item.appid === 2)).toEqual([before[1]]);

  if (rest.length) await press(page, "Wishlist");
  await run(page, `m.addWishlistItem({ appid: 1, title: "Zzyx 1", notes: "written later" })`);
  const newer = (await saved()).find((item) => item.appid === 1);
  await expect(button(other, 1)).toHaveText("Wishlisted");
  await press(other, "Wishlist");
  await press(other, "Wishlisted");
  expect((await saved()).filter((item) => item.appid === 1)).toEqual([newer]);
});

for (const path of ["/deals", "/explore"]) {
  test(`${path} says that the wishlist can't be read, and tries again only after a pause`, async ({ page }) => {
    await start(page, [wish(1), wish(2)], [1, 2]);
    const message = page.getByText("the wishlist is broken");
    const other = await page.context().newPage();
    await other.goto("/settings");

    // It breaks while the page is open.
    await page.goto(path);
    await expect(page.getByRole("button", { name: "Wishlisted" })).toHaveCount(2);
    await setBroken(page, true);
    await run(other, `m.removeWishlistItem(1, "user")`);
    await expect(message).toBeVisible();
    expect(await readsIn(page, 5000)).toBeLessThanOrEqual(5);
    await expect(message).toBeVisible();

    // It is broken from the start, and then readable again.
    await page.reload();
    await expect(message).toBeVisible();
    await page.waitForTimeout(500);
    expect(await readsIn(page, 5000)).toBeLessThanOrEqual(5);
    await expect(message).toBeVisible();
    await setBroken(page, false);
    if (path === "/deals") await page.getByRole("button", { name: "Refresh deals" }).click();
    await expect(button(page, 2)).toHaveText("Wishlisted");
    await expect(message).toHaveCount(0, { timeout: 8000 });
    await run(other, `m.removeWishlistItem(2, "user")`);
    await expect(button(page, 2)).toHaveText("Wishlist", { timeout: 1000 });
    expect(await readsIn(page, 3000)).toBeLessThanOrEqual(1);
  });
}

for (const slower of [1, 6]) {
  test(`Explore never draws a wished game with another label at opening, processor ${slower} times slower`, async ({ page }) => {
    test.slow();
    const many = Array.from({ length: 500 }, (_, index) => index + 1);
    await start(page, many.map((appid) => wish(appid)), many.slice(0, 20));
    // Every label from the first one on, before the page's own code runs.
    await page.addInitScript(() => {
      const labels = new Set<string>();
      Object.assign(window, { __labels: labels });
      new MutationObserver(() => {
        for (const button of document.querySelectorAll("article button")) labels.add(button.textContent ?? "");
      }).observe(document, { subtree: true, childList: true, characterData: true });
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: slower });
    for (let opening = 0; opening < 6; opening++) {
      // By its address, and through the menu, where the database is open already.
      await page.goto(opening % 2 ? "/settings" : "/explore");
      if (opening % 2) {
        await page.waitForTimeout(1000);
        await page.getByRole("link", { name: "Explore", exact: true }).first().click();
      }
      await expect(page.getByRole("button", { name: "Wishlisted" })).toHaveCount(20, { timeout: 20_000 });
      await page.waitForTimeout(300);
      expect(await page.evaluate(() => [...(window as unknown as { __labels: Set<string> }).__labels])).toEqual(["Wishlisted"]);
      // One, and a second one because the dev server mounts everything twice.
      expect((await watched(page)).reads).toBeLessThanOrEqual(2);
    }
  });
}

for (const path of ["/deals", "/explore"]) {
  test(`${path} shows what is saved after one press, also when no other tab can tell of its changes`, async ({ page }) => {
    await page.context().addInitScript(() => void Reflect.deleteProperty(window, "BroadcastChannel"));
    await start(page, [wish(1), wish(2)], [1, 2]);
    const other = await page.context().newPage();
    await other.goto("/settings");
    await page.goto(path);
    await expect(page.getByRole("button", { name: "Wishlisted" })).toHaveCount(2);
    const saved = async () => (await dumpStores(page)).wishlists.some((item) => item.appid === 1);

    // Taken off in the other tab, twice: at first this tab has only read once, then it has seen presses of its own.
    for (let round = 0; round < 2; round++) {
      await run(other, `m.removeWishlistItem(1, "user")`);
      await page.waitForTimeout(300);
      await expect(button(page, 1)).toHaveText("Wishlisted");
      await button(page, 1).click();
      await expect(button(page, 1)).toHaveText("Wishlist");
      expect(await saved()).toBe(false);
      await button(page, 1).click();
      await expect(button(page, 1)).toHaveText("Wishlisted");
      await expect.poll(saved).toBe(true);
    }

    // The other way round: added in the other tab, and this press finds it there.
    await button(page, 1).click();
    await expect(button(page, 1)).toHaveText("Wishlist");
    await run(other, `m.addWishlistItem({ appid: 1, title: "Zzyx 1" })`);
    await page.waitForTimeout(300);
    await button(page, 1).click();
    await expect(button(page, 1)).toHaveText("Wishlisted");
    expect((await dumpStores(page)).wishlists.filter((item) => item.appid === 1)).toHaveLength(1);
  });
}
