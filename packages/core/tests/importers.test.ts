import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCSVTable } from "../src/csv";
import { extractTitle, rowsToEntities } from "../src/importers";
import { cleanSearchTitle, currencyInPrice, normalizeCurrencyCode, parseAmount, parseHours, pricePerHour } from "../src/normalize";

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

describe("a plain list of links", () => {
  const read = (text: string) => {
    const { rows, headers, isList } = parseCSVTable(text);
    const { identities, library, withoutLink } = rowsToEntities(rows, { title: headers[0] }, isList);
    const titleById = new Map(identities.map((identity) => [identity.id, identity.title]));
    return {
      identities,
      library,
      titles: [...titleById.values()],
      withoutLink: library.filter((item) => withoutLink.includes(item.id)).map((item) => titleById.get(item.identityId)),
    };
  };

  it("reads every game in the example file", () => {
    const list = read(readFileSync(new URL("../../../csvexample/steamcsvexample.csv", import.meta.url), "utf8"));
    expect(list.library).toHaveLength(734);
    expect(new Set(list.titles).size).toBe(734);
    expect(list.titles).toContain("Pony Island");
    expect(list.titles).toContain("Yes, Your Grace");
    expect(list.titles.filter((title) => title.startsWith("Warhammer 40,000: "))).toHaveLength(12);
    expect(list.withoutLink).toEqual(["Clair Obscur: Expedition 33"]);
    expect(list.identities[0].appid).toBe(405640);
  });

  it.each([
    ["a heading with a comma", "My Steam games, October 2025", ["My Steam games, October 2025"]],
    ["two headings", "My Steam games\r\nOctober 2025", ["My Steam games", "October 2025"]],
    ["a column name and a game without a link", "Title\r\nElden Ring", ["Elden Ring"]],
  ])("reads every game in the example file below %s", (_name, opening, named) => {
    const example = readFileSync(new URL("../../../csvexample/steamcsvexample.csv", import.meta.url), "utf8");
    const list = read(`${opening}\r\n${example}`);
    expect(list.titles).toEqual([...named, ...read(example).titles]);
    expect(list.library).toHaveLength(734 + named.length);
    expect(list.withoutLink).toEqual([...named, "Clair Obscur: Expedition 33"]);
  });

  it("reads a short list in which most titles hold a comma", () => {
    const list = read(
      [
        "My games, 2025",
        "Yes, Your Grace: https://store.steampowered.com/app/1115690",
        "Warhammer 40,000: Mechanicus: https://store.steampowered.com/app/673880",
        "Celeste",
      ].join("\n"),
    );
    expect(list.titles).toEqual(["My games, 2025", "Yes, Your Grace", "Warhammer 40,000: Mechanicus", "Celeste"]);
  });

  it.each([
    ["first", "Title,Price\nHades: https://a.example/1,5\n\"Yes, Your Grace: https://a.example/2\",6"],
    ["last", "Price,Title\n5,Hades: https://a.example/1\n6,\"Yes, Your Grace: https://a.example/2\""],
    ["last, after semicolons", "Price;Title\n5;Hades: https://a.example/1\n6;Yes, Your Grace: https://a.example/2"],
  ])("keeps a table a table when every title cell holds a link and stands %s", (_name, text) => {
    const { rows, isList } = parseCSVTable(text);
    expect(isList).toBe(false);
    const { identities, library } = rowsToEntities(rows, { title: "Title", price: "Price" });
    expect(identities.map((identity) => identity.title)).toEqual(["Hades", "Yes, Your Grace"]);
    expect(library.map((item) => item.price)).toEqual([5, 6]);
  });

  it("names the lines without a link, wherever they stand", () => {
    const list = read("My shelf\r\nPapers, Please: https://store.steampowered.com/app/239030\r\n\r\nYes, Your Grace");
    expect(list.titles).toEqual(["My shelf", "Papers, Please", "Yes, Your Grace"]);
    expect(list.withoutLink).toEqual(["My shelf", "Yes, Your Grace"]);
  });

  it("does not take a column name for a game", () => {
    expect(read("Title\nPapers, Please: https://store.steampowered.com/app/239030").titles).toEqual(["Papers, Please"]);
  });

  it("reads titles that a spreadsheet program put in quotes, or set apart with a comma", () => {
    const list = read(
      'Hades,https://store.steampowered.com/app/1145360\n"Papers, Please: https://store.steampowered.com/app/239030"\n"The 7"" Record, Live",https://example.com/7',
    );
    expect(list.titles).toEqual(["Hades", "Papers, Please", 'The 7" Record, Live']);
  });

  it("leaves tables with links alone", () => {
    const { rows, isList } = parseCSVTable("Title,Link\nHades,https://store.steampowered.com/app/1145360");
    expect(isList).toBe(false);
    expect(rows).toEqual([{ Title: "Hades", Link: "https://store.steampowered.com/app/1145360" }]);
  });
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

  it("drops no row of a table when one title cell holds a link", () => {
    const { rows } = parseCSVTable("Title,Price\nHades,5\nPortal 2: https://store.steampowered.com/app/620,6\nCeleste,7\n,8");
    const result = rowsToEntities(rows, { title: "Title", price: "Price" });
    expect(result.identities.map((identity) => identity.title)).toEqual(["Hades", "Portal 2", "Celeste"]);
    expect(result.skipped).toBe(1);
    expect(result.withoutLink).toEqual([]);
  });

  it("keeps titles whole in the app's own export only", () => {
    const row = { title: "Same | One", platform: "PC" };
    expect(titles([{ ...row, identityId: "a" }], { title: "title" })).toEqual(["Same | One"]);
    expect(titles([row], { title: "title" })).toEqual(["Same"]);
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

  it("reads the currency next to the price before the one in its column", () => {
    const rows = [{ t: "A", p: "€12.50", c: "" }, { t: "B", p: "20 TL", c: "USD" }, { t: "C", p: "$5", c: "" }];
    const { library } = rowsToEntities(rows, { title: "t", price: "p", currencyCode: "c" });
    expect(library.map(({ price, currencyCode }) => [price, currencyCode])).toEqual([[12.5, "EUR"], [20, "TRY"], [5, undefined]]);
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

describe("currencyInPrice", () => {
  it.each([
    ["€12.50", "EUR"],
    ["12,50 € (sale)", "EUR"],
    ["20 TL", "TRY"],
    ["20TL", "TRY"],
    ["₺1.299,90", "TRY"],
    ["USD 5", "USD"],
    ["5 usd", "USD"],
    ["$5 CAD", "CAD"],
    ["$5", null],
    ["¥500", null],
    ["R$ 5", null],
    ["5 for two", null],
    ["€5 / £4", null],
    [5, null],
  ])("reads %s as %s", (text, code) => expect(currencyInPrice(text)).toBe(code));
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

describe("games of one title in a file", () => {
  const link = (appid?: number) => (appid ? `https://store.steampowered.com/app/${appid}` : "");
  const appids = (...links: Array<number | undefined>) => {
    const { identities, library } = rowsToEntities(links.map((appid) => ({ Title: "Prey", Link: link(appid) })), { title: "Title" });
    return library.map((row) => identities.find(({ id }) => id === row.identityId)?.appid);
  };
  it("are apart if their Steam numbers differ, else one", () => {
    expect(appids(3970, 480490, 3970)).toEqual([3970, 480490, 3970]);
    expect(appids(undefined, 3970, 480490, undefined)).toEqual([undefined, 3970, 480490, undefined]);
  });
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
