import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCSVTable } from "../src/csv";
import { extractTitle, findSteamLink, rowsToEntities } from "../src/importers";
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

describe("a file read the other way", () => {
  const example = readFileSync(new URL("../../../csvexample/steamcsvexample.csv", import.meta.url), "utf8");
  const read = (text: string, as?: "list" | "table") => {
    const { rows, isList } = parseCSVTable(text, as);
    const [title] = Object.keys(rows[0]);
    const { identities, library, withoutLink } = rowsToEntities(rows, { title, platform: "Platform", price: "Price" }, isList);
    const titleOf = (id: string) => identities.find((identity) => identity.id === id)!.title;
    return {
      isList,
      games: library.map((item) => [titleOf(item.identityId), identities.find(({ id }) => id === item.identityId)!.platform, item.price, item.currencyCode]),
      titles: library.map((item) => titleOf(item.identityId)),
      withoutLink: library.filter(({ id }) => withoutLink.includes(id)).map((item) => titleOf(item.identityId)),
    };
  };

  it("gives all titles of the example under a heading with a comma, and names the heading", () => {
    const text = `Games, 2025\n${example.trim().replace(/:\s*(?=https?:)/g, ", ")}`;
    expect(read(text).isList).toBe(false);
    const list = read(text, "list");
    expect(list.isList).toBe(true);
    expect(list.titles).toEqual(["Games, 2025", ...read(example).titles]);
    expect(list.titles).toHaveLength(735);
    expect(list.withoutLink).toEqual(["Games, 2025", "Clair Obscur: Expedition 33"]);
  });

  it("gives plain titles without links as a list", () => {
    const text = "Hades\nYes, Your Grace\nCeleste";
    expect(parseCSVTable(text).isList).toBe(false);
    expect(read(text, "list").titles).toEqual(["Hades", "Yes, Your Grace", "Celeste"]);
  });

  it("gives a table whose notes hold links as a table", () => {
    const text = "Title, Platform, Price, Notes\nHades, Switch, €5, see https://a.example/1\nCeleste, Xbox, €6, Steam: https://a.example/2";
    expect(parseCSVTable(text).isList).toBe(true);
    expect(read(text, "table").games).toEqual([["Hades", "Switch", 5, "EUR"], ["Celeste", "Xbox", 6, "EUR"]]);
  });

  it("changes nothing when it is read that way anyway", () => {
    expect(parseCSVTable(example, "list")).toEqual(parseCSVTable(example));
    const table = "Title,Price\nHades,5";
    expect(parseCSVTable(table, "table")).toEqual(parseCSVTable(table));
    expect(parseCSVTable("Hades", "table").rows).toEqual([]);
  });
});

describe("what a file holds that is not taken along", () => {
  const map = { title: "Title", platform: "Platform", status: "Status", price: "Price", currencyCode: "Currency", playedHours: "Hours" };
  const row = (cells: Partial<Record<"Title" | "Platform" | "Status" | "Price" | "Currency" | "Hours", string>>) => ({
    Title: "A", Platform: "", Status: "", Price: "", Currency: "", Hours: "", ...cells,
  });
  const notUnderstood = (...rows: ReturnType<typeof row>[]) =>
    rowsToEntities(rows, map).notUnderstood.map(({ field, value, count, example }) => [field, value, count, ...(example ? [example] : [])]);

  it("names each value that is not understood, with its number of rows", () => {
    expect(
      notUnderstood(
        row({ Status: "Completed", Platform: "Wii U", Price: "12€50", Hours: "15-20" }),
        row({ Status: "Completed", Price: "-€5" }),
        row({ Price: "TRY 5 (EUR 1)" }),
      ),
    ).toEqual([
      ["platform", "Wii U", 1],
      ["status", "Completed", 2],
      ["price", "12€50", 1],
      ["playedHours", "15-20", 1],
      ["price", "-€5", 1],
      ["price", "TRY 5 (EUR 1)", 1],
    ]);
  });

  it("names a currency once, whether it stands in its column or at the price", () => {
    expect(notUnderstood(row({ Price: "5 Euro" }), row({ Price: "19.99 Euro" }), row({ Price: "7", Currency: "Euro" }), row({ Price: "$5" }))).toEqual([
      ["currencyCode", "Euro", 3, "5 Euro"],
      ["currencyCode", "$", 1, "$5"],
    ]);
  });

  it("names nothing that is understood, empty or of no use", () => {
    expect(
      notUnderstood(
        row({ Status: "Beaten", Platform: "PS5", Price: "$19.99", Currency: "USD", Hours: "11h 30m" }),
        row({ Price: "5 EUR", Currency: "Euro" }),
        row({ Price: "5" }),
        row({ Currency: "Euro" }),
        row({ Title: "", Status: "Completed" }),
      ),
    ).toEqual([]);
  });

  it("joins values that differ only in capitals, and tells which rows have them", () => {
    const { library, notUnderstood: values } = rowsToEntities([row({ Status: "Completed" }), row({ Title: "B", Status: "completed" })], map);
    expect(values).toEqual([{ field: "status", value: "Completed", count: 2, rowIds: library.map(({ id }) => id) }]);
  });

  it("names a currency at the price that the currency column overrules, unless the two agree", () => {
    const taken = (Price: string, Currency: string) =>
      rowsToEntities([row({ Price, Currency })], map).notUnderstood.map(({ value, example, takenAs }) => [value, example, takenAs]);
    expect(taken("5 Euro", "TRY")).toEqual([["Euro", "5 Euro", "TRY"]]);
    expect(taken("$5", "TRY")).toEqual([["$", "$5", "TRY"]]);
    for (const [price, currency] of [["5 Euro", "EUR"], ["$5", "CAD"], ["100 kr", "SEK"], ["5", "TRY"], ["\u20ac5", "TRY"]]) {
      expect(taken(price, currency)).toEqual([]);
    }
  });

  it("shows nested values of a JSON file as text", () => {
    const nested = { Title: "", Notes: { score: 9 }, Tags: ["a", "b"] } as unknown as Record<string, string>;
    expect(rowsToEntities([nested], map).untitled).toEqual([{ Notes: '{"score":9}', Tags: "a,b" }]);
  });

  it("gives what the rows without a title hold", () => {
    const { untitled, skipped } = rowsToEntities([row({}), row({ Title: "https://a.example/1", Price: "5" }), row({ Title: "", Status: "Owned" })], map);
    expect(untitled).toEqual([{ Title: "https://a.example/1", Price: "5" }, { Status: "Owned" }]);
    expect(skipped).toBe(2);
  });

  it("finds none of this in the example file", () => {
    const example = readFileSync(new URL("../../../csvexample/steamcsvexample.csv", import.meta.url), "utf8");
    const { rows, headers } = parseCSVTable(example);
    expect(rowsToEntities(rows, { title: headers[0] }, true)).toMatchObject({ untitled: [], notUnderstood: [] });
  });

  it("tells which column a Steam number comes from", () => {
    const link = "https://store.steampowered.com/app/620";
    expect(findSteamLink({ Title: "Portal 2", Notes: "see https://a.example", Link: link })).toEqual({ appid: 620, column: "Link" });
    expect(findSteamLink({ Title: "Portal 2" })).toBeUndefined();
  });
});
