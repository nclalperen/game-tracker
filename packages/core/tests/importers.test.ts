import { describe, expect, it } from "vitest";
import { extractTitle, rowsToEntities } from "../src/importers";
import { cleanSearchTitle, normalizeCurrencyCode, parseAmount, parseHours, pricePerHour } from "../src/normalize";

const titles = (rows: Record<string, string>[], map: Parameters<typeof rowsToEntities>[1]) =>
  rowsToEntities(rows, map).identities.map((identity) => identity.title);

describe("extractTitle", () => {
  it.each(["Half-Life", "Half-Life 2", "The Witcher 3: Wild Hunt", "Marvel's Spider-Man", "Ys VIII – Lacrimosa", "Ys VIII -Lacrimosa of DANA-"])(
    "keeps %s whole",
    (title) => expect(extractTitle(title)).toBe(title),
  );

  it.each([
    ["Pony Island: https://store.steampowered.com/app/405640", "Pony Island"],
    ["Ori: Definitive Edition - https://store.steampowered.com/app/387290/", "Ori: Definitive Edition"],
    ["Hades | PC | played", "Hades"],
    ["Tunic - https://example.com/tunic", "Tunic"],
    ["Ys VIII -Lacrimosa of DANA-: https://store.steampowered.com/app/579180", "Ys VIII -Lacrimosa of DANA-"],
    ["Mega Man X: ", "Mega Man X"],
    ["https://store.steampowered.com/app/620", ""],
  ])("reads the title from %s", (text, title) => expect(extractTitle(text)).toBe(title));
});

describe("rowsToEntities", () => {
  it("does not merge games whose names start alike", () => {
    expect(titles([{ t: "Half-Life" }, { t: "Half-Life 2" }], { title: "t" })).toEqual(["Half-Life", "Half-Life 2"]);
  });

  it("keeps games without a Steam link when the file has other columns", () => {
    const rows = [
      { Title: "Portal 2", Platform: "PC", Link: "https://store.steampowered.com/app/620" },
      { Title: "Celeste", Platform: "Switch", Link: "" },
    ];
    expect(titles(rows, { title: "Title", platform: "Platform" })).toEqual(["Portal 2", "Celeste"]);
  });

  it("skips headings in a plain list of links, and counts them", () => {
    const rows = [{ list: "My games" }, { list: "Psychonauts: https://store.steampowered.com/app/3830" }, { list: "" }];
    const result = rowsToEntities(rows, { title: "list" });
    expect(result.identities.map((identity) => identity.title)).toEqual(["Psychonauts"]);
    expect(result.skipped).toBe(2);
  });

  it("gives each price the currency from its own row, and never makes one up", () => {
    const rows = [
      { t: "A", p: "299,90", c: "try" },
      { t: "B", p: "$19.99", c: "USD" },
      { t: "C", p: "10", c: "" },
      { t: "D", p: "", c: "EUR" },
      { t: "E", p: "free?", c: "EUR" },
    ];
    const { library } = rowsToEntities(rows, { title: "t", price: "p", currencyCode: "c" });
    expect(library.map(({ price, currencyCode }) => [price, currencyCode])).toEqual([
      [299.9, "TRY"],
      [19.99, "USD"],
      [10, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ]);
  });

  it("stores hours played as minutes", () => {
    const rows = [{ t: "A", h: "11" }, { t: "B", h: "1,5" }, { t: "C", h: "" }, { t: "D", h: "0" }];
    const { library } = rowsToEntities(rows, { title: "t", playedHours: "h" });
    expect(library.map((item) => item.playtimeForeverMin)).toEqual([660, 90, undefined, 0]);
  });

  it("accepts numbers, as JSON files have them", () => {
    const rows = [{ t: 1942, p: 5, h: 2 }] as unknown as Record<string, string>[];
    const { identities, library } = rowsToEntities(rows, { title: "t", price: "p", playedHours: "h" });
    expect(identities[0].title).toBe("1942");
    expect(library[0]).toMatchObject({ price: 5, playtimeForeverMin: 120 });
  });
});

describe("normalizeCurrencyCode", () => {
  it.each([
    ["eur", "EUR"],
    ["TL", "TRY"],
    [" tl ", "TRY"],
    ["\u20ba", "TRY"],
    ["\u20ac", "EUR"],
    ["\u00a3", "GBP"],
    ["$", null],
    ["\u00a5", null],
    ["", null],
  ])("reads %s as %s", (text, code) => expect(normalizeCurrencyCode(text)).toBe(code));
});

describe("parseAmount", () => {
  it.each([
    ["19.99", 19.99],
    ["19,99", 19.99],
    ["₺1.299,90", 1299.9],
    ["$1,299.90", 1299.9],
    ["1.299", 1299],
    ["1,234,567", 1234567],
    ["0.125", 0.125],
    ["1 299,00 TL", 1299],
    ["0", 0],
    ["-5", undefined],
    ["", undefined],
    ["n/a", undefined],
    ["10-20", undefined],
  ])("reads %s as %s", (text, amount) => expect(parseAmount(text)).toBe(amount));
});

describe("parseHours", () => {
  it.each([
    ["11", 11],
    ["11.5 hours", 11.5],
    ["11h 30m", 11.5],
    ["45m", 0.75],
    ["11:30", 11.5],
    ["-", undefined],
  ])("reads %s as %s", (text, hours) => expect(parseHours(text)).toBe(hours));
});

it("pricePerHour keeps cents, so small amounts don't become 0", () => {
  expect(pricePerHour(5, 20)).toBe(0.25);
  expect(pricePerHour(299, 17)).toBe(17.59);
});

describe("cleanSearchTitle", () => {
  it.each([
    ["Tetris Effect: Connected", "Tetris Effect Connected"],
    ["The Crew™ 2", "The Crew 2"],
    ["Dark Souls(R) III", "Dark Souls III"],
    ["NieR:Automata", "NieR Automata"],
  ])("searches for %s as %s", (title, cleaned) => expect(cleanSearchTitle(title)).toBe(cleaned));
});
