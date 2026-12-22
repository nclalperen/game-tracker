import { test, expect } from "@playwright/test";
import { openEmptyApp, putRows } from "./suggestions-library";

test("Deals counts price per hour, each currency on its own", async ({ page }) => {
  const now = new Date().toISOString();
  const games = [
    { appid: 1, title: "Dear per hour", currency: "USD", final: 6000, hours: 4 },
    { appid: 2, title: "Cheap per hour", currency: "USD", final: 500, hours: 50 },
    { appid: 3, title: "Lira dear", currency: "TRY", final: 60000, hours: 4 },
    { appid: 4, title: "Lira cheap", currency: "TRY", final: 5000, hours: 50 },
  ];
  await openEmptyApp(page);
  await putRows(page, {
    identities: games.map(({ appid, title, hours }) => ({
      id: `id-${appid}`,
      title,
      platform: "PC",
      appid,
      ttbMedianMainH: hours,
      ocScore: 80,
    })),
    wishlists: games.map(({ appid, title, currency, final }) => ({
      appid,
      title,
      currency,
      final,
      initial: final * 2,
      discountPercent: 50,
      source: "user",
      addedAtISO: now,
      lastFetchedISO: now,
    })),
  });
  await page.goto("/deals");
  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(4);
  const titles = await cards.getByRole("heading").allInnerTexts();
  expect(titles.slice(0, 2).sort()).toEqual(["Cheap per hour", "Lira cheap"]);
  expect(titles.slice(2).sort()).toEqual(["Dear per hour", "Lira dear"]);
});
