import { expect, test, type Page } from "@playwright/test";
import { dumpStores } from "./data-helpers";

type Paid = { price?: number; currencyCode?: string };

/** Fills the library with games named after their prices. */
async function openGames(page: Page, games: Record<string, Paid>, usualCurrency?: string) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Where are your games now?" })).toBeVisible();
  await page.evaluate(
    async ([games, usualCurrency]) => {
      const { db, setPriceCurrency } = await import(/* @vite-ignore */ "/src/db.ts" as string);
      if (usualCurrency) await setPriceCurrency(usualCurrency);
      await db.identities.bulkPut(Object.keys(games).map((title) => ({ id: title, title, platform: "PC" })));
      await db.library.bulkPut(
        Object.entries(games).map(([title, paid]) => ({ id: title, identityId: title, status: "Backlog", ...paid })),
      );
    },
    [games, usualCurrency] as const,
  );
  await page.reload();
}

const card = (page: Page, title: string) =>
  page.getByRole("article").filter({ has: page.getByRole("button", { name: title, exact: true }) });

/** Opens a game from the grid and returns its details beside it. */
async function openDetails(page: Page, title: string) {
  await card(page, title).getByRole("button", { name: title, exact: true }).click();
  return page.getByRole("complementary", { name: `${title} details` });
}

const saved = async (page: Page, title: string) => {
  const row = (await dumpStores(page)).library.find((entry) => entry.id === title);
  return [row?.status, row?.price ?? null, row?.priceTRY ?? null, row?.currencyCode ?? null];
};

async function edit(page: Page, title: string, change: (dialog: ReturnType<Page["getByRole"]>) => Promise<unknown>) {
  await (await openDetails(page, title)).getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: `Edit ${title}` });
  await change(dialog);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
}

test("a new price takes the currency for new prices, and another one can be chosen", async ({ page }) => {
  await openGames(page, { First: {}, Second: {} }, "EUR");
  await edit(page, "First", (dialog) => dialog.getByLabel("Price you paid").fill("15"));
  expect(await saved(page, "First")).toEqual(["Backlog", 15, 15, "EUR"]);
  await expect(page.getByRole("complementary").getByText("€15", { exact: true })).toBeVisible();

  await edit(page, "Second", async (dialog) => {
    await dialog.getByLabel("Price you paid").fill("20");
    await dialog.getByRole("combobox", { name: "Currency" }).selectOption("PLN");
  });
  expect(await saved(page, "Second")).toEqual(["Backlog", 20, 20, "PLN"]);
});

test("changing only the status adds no price and no currency", async ({ page }) => {
  await openGames(page, { "No price": {}, "No currency": { price: 42.5 }, Pounds: { price: 10, currencyCode: "GBP" } }, "EUR");
  for (const title of ["No price", "No currency", "Pounds"]) {
    await edit(page, title, (dialog) => dialog.getByRole("combobox", { name: "Status" }).selectOption("Playing"));
  }
  expect(await saved(page, "No price")).toEqual(["Playing", null, null, null]);
  expect(await saved(page, "No currency")).toEqual(["Playing", 42.5, 42.5, null]);
  expect(await saved(page, "Pounds")).toEqual(["Playing", 10, 10, "GBP"]);
});

test("prices show their own sign, in the details and in the list", async ({ page }) => {
  const shown = { Euro: "€15", Pound: "£10.50", Yen: "¥5,990", Lira: "₺299", Dollar: "$20", Unknown: "42.50 (no currency)" };
  await openGames(page, {
    Euro: { price: 15, currencyCode: "EUR" },
    Pound: { price: 10.5, currencyCode: "GBP" },
    Yen: { price: 5990, currencyCode: "JPY" },
    Lira: { price: 299, currencyCode: "TRY" },
    Dollar: { price: 20, currencyCode: "USD" },
    Unknown: { price: 42.5 },
  });
  for (const [title, price] of Object.entries(shown)) {
    await expect((await openDetails(page, title)).locator("dd").getByText(price, { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "Set currency" }).click();
  await expect(page.getByRole("dialog", { name: "Edit Unknown" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "List", exact: true }).click();
  for (const price of Object.values(shown)) {
    await expect(page.getByRole("cell", { name: price, exact: true })).toBeVisible();
  }
});

/** Opens the details of a game Steam sells, with this price already saved on this device. */
async function openSteamGame(page: Page, final: number) {
  await openGames(page, { Celeste: { price: 3, currencyCode: "EUR" } });
  await page.evaluate(async (final) => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.identities.update("Celeste", { appid: 504230 });
    const lastFetchedISO = new Date().toISOString();
    await db.steamPrices.put({ appid: 504230, currency: "USD", initial: final, final, discountPercent: 0, lastFetchedISO });
  }, final);
  await page.reload();
  await card(page, "Celeste").getByRole("button", { name: "Celeste", exact: true }).click();
}

const steamPriceNow = (page: Page, title: string) =>
  page
    .getByRole("complementary", { name: `${title} details` })
    .locator("dl > div")
    .filter({ hasText: "Price now" })
    .locator("dd");

test("a Steam price saved as 499 shows as $4.99 in the details", async ({ page }) => {
  await openSteamGame(page, 499);
  await expect(steamPriceNow(page, "Celeste")).toHaveText("$4.99");
});

test("Steam prices the look-up saves after an import show the real amount", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: { appid: number; region?: string }) => {
          if (command === "get_steam_price_try" && args.region === "jp") {
            return { price: { 504230: 575, 620: 280 }[args.appid], currency: "JPY" };
          }
          if (command.startsWith("plugin:")) return null;
          throw `${command} is not mocked`;
        },
      },
    });
  });
  await openGames(page, { Celeste: {}, "Portal 2": {} });
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.settings.put({ key: "steam.region", value: "jp" });
    const { getEnrichmentRunner } = await import(/* @vite-ignore */ "/src/state/enrichmentRunner.ts" as string);
    const games = [
      { id: "Celeste", identityId: "Celeste", title: "Celeste", appid: 504230 },
      { id: "Portal 2", identityId: "Portal 2", title: "Portal 2", appid: 620 },
    ];
    for (const { id, appid } of games) await db.identities.update(id, { appid });
    const runner = getEnrichmentRunner();
    await runner.start(games);
    while (!runner.getSnapshot().finished) await new Promise((done) => setTimeout(done, 100));
  });
  await page.reload();
  for (const [title, price] of [["Celeste", "¥575"], ["Portal 2", "¥280"]]) {
    await card(page, title).getByRole("button", { name: title, exact: true }).click();
    await expect(steamPriceNow(page, title)).toHaveText(price);
  }
});

test("Steam price in Edit only fills the field, and Save keeps it", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string) => {
          if (command === "get_steam_price_try") return { price: 1.43, currency: "USD" };
          if (command.startsWith("plugin:")) return null;
          throw `${command} is not mocked`;
        },
      },
    });
  });
  await openGames(page, { "Portal 2": { price: 1.99 } });
  await page.evaluate(async () => {
    const { db } = await import(/* @vite-ignore */ "/src/db.ts" as string);
    await db.identities.update("Portal 2", { appid: 620 });
  });
  await page.reload();

  await page.getByRole("button", { name: "List", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Portal 2" });
  const lookUp = async () => {
    await page.getByRole("button", { name: "Edit Portal 2" }).click();
    await expect(dialog.getByLabel("Price you paid")).toHaveValue("1.99");
    await dialog.getByRole("button", { name: "Steam price", exact: true }).click();
    await expect(dialog.getByText("Steam says $1.43.")).toBeVisible();
    await expect(dialog.getByLabel("Price you paid")).toHaveValue("1.99");
    await dialog.getByRole("button", { name: "Use it" }).click();
    await expect(dialog.getByLabel("Price you paid")).toHaveValue("1.43");
    await expect(dialog.getByRole("combobox", { name: "Currency" })).toHaveValue("USD");
  };

  await lookUp();
  expect(await saved(page, "Portal 2")).toEqual(["Backlog", 1.99, 1.99, null]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("cell", { name: "1.99 (no currency)", exact: true })).toBeVisible();
  expect(await saved(page, "Portal 2")).toEqual(["Backlog", 1.99, 1.99, null]);

  await lookUp();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await saved(page, "Portal 2")).toEqual(["Backlog", 1.43, 1.43, "USD"]);
});

for (const [mode, theme] of [["Day", "light"], ["Night", "dark"]]) {
  test(`The details can be read in ${mode} mode`, async ({ page }) => {
    await page.addInitScript((theme) => localStorage.setItem("gt.theme", theme), theme);
    await openSteamGame(page, 499);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const snapshot = page.getByRole("complementary", { name: "Celeste details" });
    await expect(steamPriceNow(page, "Celeste")).toBeVisible();
    if (process.env.SNAPSHOT_PICTURE) await snapshot.screenshot({ path: process.env.SNAPSHOT_PICTURE });

    const contrasts = await snapshot.evaluate((box) => {
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      /** Paints colours on top of each other, so see-through ones come out as they look. */
      const paint = (colours: string[]) => {
        canvas.clearRect(0, 0, 1, 1);
        for (const colour of colours) {
          canvas.fillStyle = colour;
          canvas.fillRect(0, 0, 1, 1);
        }
        return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const luminance = (rgb: number[]) => {
        const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return [...box.querySelectorAll("h2, h3, p, label, dt, dd")].map((element) => {
        const backgrounds: string[] = [];
        for (let at: Element | null = element; at; at = at.parentElement) backgrounds.unshift(getComputedStyle(at).backgroundColor);
        const back = luminance(paint(backgrounds));
        const text = luminance(paint([...backgrounds, getComputedStyle(element).color]));
        return { text: element.textContent, ratio: (Math.max(back, text) + 0.05) / (Math.min(back, text) + 0.05) };
      });
    });
    expect(contrasts.length).toBeGreaterThan(10);
    expect(contrasts.filter(({ ratio }) => ratio < 4.5)).toEqual([]);
  });
}
