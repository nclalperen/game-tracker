import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCSVTable } from "../src/csv";
import { applyPicks, extractTitle, findSteamLink, NO_CURRENCY, NOT_SURE, rowsToEntities } from "../src/importers";
import { mergeGames, type MergeOptions } from "../src/matchLibrary";
import { cleanSearchTitle, currencyInPrice, normalizeCurrencyCode, normalizeStatus, parseAmount, parseHours, pricePerHour, USUAL_CURRENCIES } from "../src/normalize";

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
    ["12,50 € (sale)", null],
    ["12,50 €", "EUR"],
    ["20 TL", "TRY"],
    ["20TL", "TRY"],
    ["₺1.299,90", "TRY"],
    ["USD 5", "USD"],
    ["5 usd", "USD"],
    ["$5 CAD", "CAD"],
    ["$5", null],
    ["¥500", null],
    ["kr 5", null],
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
        row({ Status: "Someday", Platform: "Wii U", Price: "12€50", Hours: "15-20" }),
        row({ Status: "Someday", Price: "-€5" }),
        row({ Price: "TRY 5 (EUR 1)" }),
      ),
    ).toEqual([
      ["platform", "Wii U", 1],
      ["status", "Someday", 2],
      ["price", "12€50", 1],
      ["playedHours", "15-20", 1],
      ["price", "-€5", 1],
      ["price", "TRY 5 (EUR 1)", 1],
    ]);
  });

  it("names a currency once, whether it stands in its column or at the price", () => {
    expect(notUnderstood(row({ Price: "5 kr" }), row({ Price: "19.99 kr" }), row({ Price: "7", Currency: "kr" }), row({ Price: "$5" }))).toEqual([
      ["currencyCode", "kr", 3, "5 kr"],
      ["currencyCode", "$", 1, "$5"],
    ]);
  });

  it("names nothing that is understood, empty or of no use", () => {
    expect(
      notUnderstood(
        row({ Status: "Beaten", Platform: "PS5", Price: "$19.99", Currency: "USD", Hours: "11h 30m" }),
        row({ Price: "5 EUR", Currency: "kr" }),
        row({ Price: "5" }),
        row({ Currency: "kr" }),
        row({ Title: "", Status: "Someday" }),
      ),
    ).toEqual([]);
  });

  it("joins values that differ only in capitals, and tells which rows have them", () => {
    const { library, notUnderstood: values } = rowsToEntities([row({ Status: "Someday" }), row({ Title: "B", Status: "someday" })], map);
    expect(values).toEqual([{ field: "status", value: "Someday", count: 2, rowIds: library.map(({ id }) => id) }]);
  });

  it("names a currency at the price that the currency column overrules, unless the two agree", () => {
    const taken = (Price: string, Currency: string) =>
      rowsToEntities([row({ Price, Currency })], map).notUnderstood.map(({ value, example, takenAs }) => [value, example, takenAs]);
    expect(taken("5 kr", "TRY")).toEqual([["kr", "5 kr", "TRY"]]);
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

describe("the status words people write", () => {
  const words = {
    Backlog:
      "backlog, backlogged, unplayed, not played, not yet played, never played, haven't played, haven’t played, not started, not yet started, unstarted, untouched, to play, to be played, want to play, plan to play, planned, play later, play next, up next, queued, to do, todo, oynanmadı, oynamadım, oynanacak, oynayacağım, başlanmadı, başlamadım",
    Playing: "playing, currently playing, now playing, still playing, replaying, in progress, ongoing, started, oynanıyor, oynuyorum, devam ediyor",
    Beaten:
      "beaten, beat, finished, finished playing, completed, complete, done, done playing, cleared, 100%, mastered, platinum, platinumed, bitti, bitirdim, bitirildi, tamamlandı, tamamladım",
    Abandoned: "abandoned, dropped, gave up, quit, stopped playing, DNF, did not finish, didn't finish, bıraktım, bırakıldı, yarım bıraktım",
    Wishlist: "wishlist, wish list, wishlisted, want to buy, to buy, istek listesi, alınacak",
    Owned: "owned, own, library, purchased, bought, satın alındı, satın aldım, aldım",
  };
  const table = new Set(Object.values(words).flatMap((list) => list.toLowerCase().split(", ")));
  /** What a new game gets, and what is named. */
  const readAll = (texts: string[]) => {
    const { library, notUnderstood } = rowsToEntities(texts.map((s, at) => ({ t: `Game ${at}`, s })), { title: "t", status: "s" });
    return { statuses: new Set(library.map(({ status }) => status)), named: new Set(notUnderstood.map(({ value }) => value.toLowerCase())) };
  };

  it.each(Object.entries(words))("reads %s in any capitals", (status, list) => {
    for (const word of list.split(", ")) {
      for (const text of [word, word.toUpperCase(), word.toLocaleUpperCase("tr"), `  ${word} `, word.replace(" ", "  "), word.replace(" ", "_"), word.replace(" ", "-")]) {
        expect([text, normalizeStatus(text)]).toEqual([text, status]);
      }
    }
  });

  it("reads Turkish letters without their dots", () => {
    for (const [text, status] of [["oynaniyor", "Playing"], ["YARIM BIRAKTIM", "Abandoned"], ["baslamadim", "Backlog"], ["ISTEK LISTESI", "Wishlist"]]) {
      expect([text, normalizeStatus(text)]).toEqual([text, status]);
    }
  });

  it.each(
    (
      "., !, ?, *, ✅, ⬜, ❌, ⏳, (, ), (PC), (paused), 2021, 40%, 100%, 40h, on PS5, soon, later, next, not, twice, already, but refunded, " +
      "~, +, &, #, …, 🎮, ☐, 1, playing, dropped, someday, DLC, mi, değil"
    ).split(", "),
  )("names a known word with %s before or behind it", (beside) => {
    const texts = [...table]
      .flatMap((word) => [`${word} ${beside}`, `${beside} ${word}`, `${word}${beside}`, `${beside}${word}`, `${word}, ${beside}`, `${word} (${beside})`, `${word} - ${beside}`])
      .filter((text) => !table.has(text.toLowerCase()));
    const { statuses, named } = readAll(texts);
    expect(statuses).toEqual(new Set(["Backlog"]));
    expect(texts.filter((text) => !named.has(text.toLowerCase()))).toEqual([]);
  });

  it.each([
    "on hold, paused, shelved, retired, played, unfinished, not finished, not beaten, unbeaten, never finished, not owned, want, preordered, multiplayer, unknown, new, yes, no, 1, 0, 50%, almost finished, playable, downloaded, unclear",
    "active, current, clear, wish, queue, stopped, won't play, will not play, not interested",
    "D̶o̶n̶e̶, Beatën, unowned, playings, in  - progress, 100 %, 1.00, Completed\u200b",
  ])("names %s, and a new game gets Backlog", (list) => {
    const texts = list.split(", ").flatMap((word) => [word, word.toUpperCase()]);
    const { statuses, named } = readAll(texts);
    expect(statuses).toEqual(new Set(["Backlog"]));
    expect(texts.filter((text) => !named.has(text.toLowerCase()))).toEqual([]);
  });
});

describe("the currencies and prices people write", () => {
  /** Price, currency and what is named, with "takenAs" behind it. */
  const read = (price: string, currency = "") => {
    const { library, notUnderstood } = rowsToEntities([{ t: "A", p: price, c: currency }], { title: "t", price: "p", currencyCode: "c" });
    return [library[0].price, library[0].currencyCode, ...notUnderstood.map(({ field, value, takenAs }) => `${field} ${value}${takenAs ? ` as ${takenAs}` : ""}`)];
  };
  const words = {
    EUR: "€, euro, euros, EURO, € EUR, EUR (€), (EUR), eur",
    TRY: "₺, TL, tl, lira, Turkish lira, Türk lirası, TÜRK LİRASI, ₺ TL, try",
    GBP: "£, pound, pounds, pound sterling, sterling",
    USD: "US$, US $, US dollar, US dollars, $ USD, USD ($), USD dollars",
    CAD: "C$, CA$, CDN$, $ CAD",
    AUD: "A$, AU$",
    NZD: "NZ$",
    BRL: "R$",
    MXN: "MX$, MXN pesos",
    PLN: "zł, zl, zloty, złoty",
    CZK: "Kč",
    HUF: "Ft",
    JPY: "yen, JPY (¥)",
    CNY: "yuan, RMB",
    INR: "₹, INR Rs",
    RUB: "₽",
    UAH: "₴",
    KRW: "₩",
    SEK: "SEK kr",
    AED: "AED",
    ALL: "ALL",
  };
  it.each(Object.entries(words))("reads %s in its column and at a price", (code, list) => {
    for (const word of list.split(", ")) {
      expect([word, ...read("5", word)]).toEqual([word, 5, code]);
      for (const price of [`5,50 ${word}`, `${word} 5.50`, `${word}5,50`, `5.50${word}`]) expect([price, ...read(price)]).toEqual([price, 5.5, code]);
    }
  });

  it("reads the usual codes in small letters, and other real ones only in capitals", () => {
    for (const code of USUAL_CURRENCIES) expect(read("5", code.toLowerCase())).toEqual([5, code]);
    expect(read("5", "aed")).toEqual([5, undefined, "currencyCode aed"]);
  });

  it.each("$, dollar, dollars, ¥, kr, Rs, lei, peso, pesos, won, real, reais, ft, all, yes, TBD, USA, XYZ, XXX, $ EUR, dollars MXN, pesos USD, EUR/USD, EUR Steam, EUR?, EUR.., € ❓".split(", "))(
    "asks about %s in the column",
    (word) => expect(read("5", word)).toEqual([5, undefined, `currencyCode ${word}`]),
  );

  it.each([
    ["$5", 5, "$"],
    ["5 dollars", 5, "dollars"],
    ["¥500", 500, "¥"],
    ["100 kr", 100, "kr"],
    ["100 kr.", 100, "kr"],
    ["Rs. 1.299,90", 1299.9, "Rs"],
    ["20 ($)", 20, "$"],
    ["20 (kr)", 20, "kr"],
    ["$20 dollars", 20, "$ dollars"],
  ])("reads the amount of %s and asks about its sign", (price, amount, sign) =>
    expect(read(price)).toEqual([amount, undefined, `currencyCode ${sign}`]),
  );

  it.each([
    ["5", 5],
    ["5.", 5],
    ["12.-", 12],
    ["12,-", 12],
    ["12,50", 12.5],
    [".99", 0.99],
    ["0.125", 0.125],
    ["1.299", 1299],
    ["1.299,90", 1299.9],
    ["1,299.90", 1299.9],
    ["1 299,90", 1299.9],
    ["1\u00a0299,90", 1299.9],
    ["1'299.90", 1299.9],
    ["1,234,567", 1234567],
    ["19.990000000000002", 19.990000000000002],
    ["2021", 2021],
  ])("reads the amount %s, alone and beside a currency", (text, amount) => {
    expect(read(text)).toEqual([amount, undefined]);
    for (const price of [`€${text}`, `EUR ${text}`, `${text} EUR`]) expect([price, ...read(price)]).toEqual([price, amount, "EUR"]);
  });

  it("doesn't take the dot of a short form for the one of an amount", () => {
    expect(read("Eur.5")).toEqual([5, "EUR"]);
    expect(read("TL.50")).toEqual([50, "TRY"]);
  });

  it.each(
    (
      "20 (EUR, Steam)|50% of €20|20 TL + %20 KDV|€20 -50%|$9.99 50% off|50% off|%75 indirim|€20 (free DLC)|5 euros off|9.99 all in|€20?|1.299.90|12.05.2021|5 10|9.99 2021|" +
      "€5.99 each|TRY 5 on sale|5 top|5 gel|5 try it|5 pound cake|5 ft|€20 (sale)|$9.99 (50% off)|9.99 (was 19.99)|TRY 5 (EUR 1)|€5 USD|£5 EUR|5 dollars MXN|$5 TRY|5 EUR or USD|" +
      "~5|about 5|<5|-5|- 5|5-|+5|5!|5*|5 ✅|5 (XYZ)|5 (PC)|5/10|5€/month|10-20|1.29.999|1 2 3|1..5|5 .|5e3|" +
      "0 (gift)|0€ gift|gift (paid half)|gift (worth 20 EUR)|free (was €20)|Free (Epic)|Free (not really)|free!|free?|Gift 🎁|not free|free with Plus|F2P, spent 5|5 EUR (gift)|" +
      "bundle|included|Game Pass"
    ).split("|"),
  )("names %s without a price", (price) => {
    expect(read(price)).toEqual([undefined, undefined, `price ${price}`]);
    expect(read(price, "EUR")).toEqual([undefined, undefined, `price ${price}`]);
  });

  it("lets the currency at the price count, and names a sign that the column's can't have", () => {
    expect(read("€5", "USD")).toEqual([5, "EUR"]);
    expect(read("5 Euro", "TRY")).toEqual([5, "EUR"]);
    for (const code of ["USD", "CAD", "AUD"]) expect(read("19.99 dollars", code)).toEqual([19.99, code]);
    expect(read("5 dollars", "EUR")).toEqual([5, "EUR", "currencyCode dollars as EUR"]);
    expect(read("5 pesos", "USD")).toEqual([5, "USD", "currencyCode pesos as USD"]);
    expect(read("5 dollars", "MXN")).toEqual([5, "MXN", "currencyCode dollars as MXN"]);
    expect(read("$5", "MXN")).toEqual([5, "MXN"]);
  });

  it.each("free, FREE, free to play, free-to-play, F2P, gift, Gift, gifted, ücretsiz, ÜCRETSİZ, bedava, hediye, HEDİYE".split(", "))(
    "reads %s as 0, and asks for no currency",
    (word) => {
      expect(read(word)).toEqual([0, undefined]);
      expect(read(word, "EUR")).toEqual([0, "EUR"]);
      expect(read(word, "kr")).toEqual([0, undefined]);
    },
  );

  it.each(["-", "--", "–", "—", "n/a", "N/A"])("takes %s for an empty cell", (cell) => {
    const map = { title: "t", status: "s", platform: "f", price: "p", currencyCode: "c", playedHours: "h" };
    const write = (text: string, price: string) => {
      const { identities, library, notUnderstood } = rowsToEntities([{ t: "A", s: text, f: text, p: price, c: text, h: text }], map);
      expect(notUnderstood).toEqual([]);
      return [identities[0].platform, { ...library[0], id: "", identityId: "" }];
    };
    expect(write(cell, cell)).toEqual(write("", ""));
    expect(write(cell, "5")).toEqual(write("", "5"));
  });

  it("reads hours and scores as before", () => {
    const { library } = rowsToEntities([{ t: "A", h: "1.299.90", o: "1.2.90" }], { title: "t", playedHours: "h", ocScore: "o" });
    expect(library[0]).toMatchObject({ playtimeForeverMin: 129990 * 60, ocScore: 1290 });
  });
});

describe("the status and currency words of a file", () => {
  const map = { title: "t", status: "s", price: "p", currencyCode: "c" };
  type Cells = { s?: string; p?: string; c?: string };
  const read = (rows: Cells[]) => rowsToEntities(rows.map((cells, at) => ({ t: `Game ${at}`, ...cells }) as Record<string, string>), map);
  /** Each word, its number of rows and what the app reads, with the price it stands at. */
  const words = (...rows: Cells[]) =>
    read(rows).words.map(({ word, rowIds, reads, example }) => `${word} ${rowIds.length} ${reads}${example ? ` (${example})` : ""}`);

  it("lists each once: those the app doesn't know first, then the known ones, the most frequent first", () => {
    const rows = [{ s: "Beaten" }, { s: "Someday" }, { s: "On hold" }, { s: "Playing" }, { s: "on_hold" }, { s: "ON  HOLD" }, { s: "beaten" }, { s: "" }, { s: "-" }];
    expect(words(...rows)).toEqual(["On hold 3 not sure", "Someday 1 not sure", "Beaten 2 Beaten", "Playing 1 Playing"]);
    const { words: found, library } = read(rows);
    expect(found[0].rowIds).toEqual([2, 4, 5].map((at) => library[at].id));
  });

  it("tells words apart whose capitals make the difference", () => {
    expect(words({ p: "5", c: "TOP" }, { p: "5", c: "top" }, { p: "5", c: "Top" })).toEqual(["top 2 not sure", "TOP 1 TOP"]);
    expect(words({ p: "5", c: "ŞEK" }, { p: "5", c: "sek" }, { p: "5", c: "SEK" }, { p: "5 Ft" }, { p: "5", c: "FT" })).toEqual([
      "ŞEK 1 not sure", "FT 1 not sure", "sek 2 SEK", "Ft 1 HUF (5 Ft)",
    ]);
  });

  it("counts each price at the word that settles it, or at the one to ask about", () => {
    const { words: found, library } = read([{ p: "5 kr", c: "TRY" }, { p: "6 kr" }, { p: "7", c: "kr." }]);
    expect(found).toMatchObject([{ word: "kr", example: "5 kr", reads: NOT_SURE, rowIds: library.map(({ id }) => id) }]);
    expect([...found[0].inColumn]).toEqual([[library[0].id, "TRY"]]);
    expect(words({ p: "5 kr", c: "SEK" })).toEqual(["SEK 1 SEK"]);
    expect(words({ p: "€5", c: "USD" }, { p: "5", c: "€" }, { p: "€5 EUR" })).toEqual(["€ 2 EUR (€5)", "€ EUR 1 EUR (€5 EUR)"]);
    expect(words({ p: "$5", c: "XYZ" }, { p: "5", c: "xyz" })).toEqual(["XYZ 2 not sure"]);
  });

  it("leaves out what has no price to pay, no currency or no title", () => {
    expect(words({ p: "free", c: "EUR" }, { p: "gift", c: "kr" }, { p: "€20 (sale)", c: "XYZ" }, { p: "", c: "kr" }, { p: "5" })).toEqual([]);
    expect(rowsToEntities([{ t: "", s: "Someday" }], map).words).toEqual([]);
  });

  it("counts free games at a word that also stands at a price, so that a pick leaves one currency", () => {
    const rows = [{ p: "free", c: "usd" }, { p: "5", c: "USD" }, { p: "0", c: "USD" }, { p: "gift", c: "XYZ" }, { p: "7", c: "XYZ" }, { p: "free", c: "kr" }, { p: "5 kr", c: "TRY" }, { p: "free", c: "EUR" }];
    expect(words(...rows)).toEqual(["XYZ 2 not sure", "kr 2 not sure (5 kr)", "usd 3 USD"]);
    const { library, words: found } = read(rows);
    const currencies = (...meanings: string[]) =>
      applyPicks({ library, statusUnknown: new Set() }, found, new Map(found.map(({ key }, at) => [key, meanings[at]])), null).library.map(({ currencyCode }) => currencyCode ?? "-");
    expect(currencies("TRY", "SEK", "GBP")).toEqual(["GBP", "GBP", "GBP", "TRY", "TRY", "SEK", "SEK", "EUR"]);
    expect(currencies(NOT_SURE, NOT_SURE, NO_CURRENCY)).toEqual(["-", "-", "-", "-", "-", "-", "TRY", "EUR"]);
  });

  it("finds none in the example file", () => {
    const { rows, headers } = parseCSVTable(readFileSync(new URL("../../../csvexample/steamcsvexample.csv", import.meta.url), "utf8"));
    expect(rowsToEntities(rows, { title: headers[0] }, true).words).toEqual([]);
  });

  it("applies a pick as if the app's own word stood in the file, also beside a file's currency", () => {
    const rows = [{ s: "On hold", p: "5 kr", c: "TRY" }, { s: "Beaten", p: "5 kr" }, { s: "on_hold", p: "€7", c: "USD" }, { p: "8" }, { s: "Beaten", p: "free", c: "EUR" }];
    const { library, words: found } = read(rows);
    for (const item of library) if (item.price != null) item.currencyCode ??= "TRY";
    const before = structuredClone(library);
    const statusUnknown = new Set([0, 2, 3].map((at) => library[at].id));
    const apply = (picks: Record<string, string>) => {
      const byKey = new Map(Object.entries(picks).map(([word, meaning]) => [found.find((entry) => entry.word === word)!.key, meaning]));
      const result = applyPicks({ library, statusUnknown }, found, byKey, "TRY");
      return result.library.map(({ id, status, currencyCode }) => `${status}${result.statusUnknown.has(id) ? "?" : ""} ${currencyCode ?? "-"}`);
    };
    const untouched = ["Backlog? TRY", "Beaten TRY", "Backlog? EUR", "Backlog? TRY", "Beaten EUR"];
    expect(apply({})).toEqual(untouched);
    expect(apply({ "On hold": NOT_SURE, kr: NOT_SURE })).toEqual(untouched);
    expect(apply({ "On hold": "Abandoned", kr: "SEK" })).toEqual(["Abandoned SEK", "Beaten SEK", "Abandoned EUR", "Backlog? TRY", "Beaten EUR"]);
    expect(apply({ kr: NO_CURRENCY })).toEqual(["Backlog? -", "Beaten -", "Backlog? EUR", "Backlog? TRY", "Beaten EUR"]);
    // A known word that is not sure after all is like one the app doesn't know: the column counts, then the file's currency.
    expect(apply({ Beaten: NOT_SURE, "€": NOT_SURE })).toEqual(["Backlog? TRY", "Backlog? TRY", "Backlog? USD", "Backlog? TRY", "Backlog? EUR"]);
    expect(library).toEqual(before);
  });
});

describe("a 0 and an amount for one game", () => {
  const map = { title: "t", price: "p", currencyCode: "c", accountId: "a", memberId: "m" };
  /** The prices after an import, whatever the order of the rows. The library has the entry for two stores if `own` is given. */
  const saved = (rows: Record<string, string>[], mode: MergeOptions["mode"] = "fill", own?: { price?: number; currencyCode?: string }) => {
    const existing = own
      ? {
          identities: [{ id: "i", title: "Hades", platform: "PC" as const }],
          library: [{ id: "l", identityId: "i", memberId: "everyone", accountId: "Steam", services: ["Steam", "Epic"], status: "Owned" as const, ...own }],
        }
      : { identities: [], library: [] };
    const results = [rows, [...rows].reverse()].map((some) => {
      const { identities, library } = rowsToEntities(some, map);
      return mergeGames(existing, { identities, library }, { mode, noMembers: true }).library.map(({ price, currencyCode }) => `${price} ${currencyCode}`).sort();
    });
    expect(results[1]).toEqual(results[0]);
    return results[0];
  };

  it.each(["free", "gift", "0"])("keeps the amount beside %s", (nothing) => {
    expect(saved([{ t: "Hades", p: nothing }, { t: "Hades", p: "€20" }])).toEqual(["20 EUR"]);
    expect(saved([{ t: "Hades", p: nothing, a: "Epic" }, { t: "Hades", p: "€20" }])).toEqual(["20 EUR"]);
    expect(saved([{ t: "Hades", p: nothing }, { t: "Hades: https://store.steampowered.com/app/1", p: "€20" }])).toEqual(["20 EUR"]);
    const stores = [{ t: "Hades", p: nothing, a: "Epic" }, { t: "Hades", p: "€20", a: "Steam" }];
    for (const mode of ["fill", "replace"] as const) expect(saved(stores, mode, {})).toEqual(["20 EUR"]);
    expect(saved(stores, "replace", { price: 7, currencyCode: "TRY" })).toEqual(["20 EUR"]);
  });

  it("leaves a price you have unless the file's values are used, a 0 too", () => {
    const rows = [{ t: "Hades", p: "free", a: "Epic" }, { t: "Hades", p: "€20", a: "Steam" }];
    expect(saved(rows, "fill", { price: 7, currencyCode: "TRY" })).toEqual(["7 TRY"]);
    expect(saved(rows, "fill", { price: 0, currencyCode: "TRY" })).toEqual(["0 TRY"]);
    expect(saved(rows, "replace", { price: 0, currencyCode: "TRY" })).toEqual(["20 EUR"]);
  });

  it("keeps the 0 of an entry of its own, and where there is no amount", () => {
    expect(saved([{ t: "Hades", p: "free", a: "Epic" }, { t: "Hades", p: "€20", a: "Steam" }])).toEqual(["0 undefined", "20 EUR"]);
    expect(saved([{ t: "Hades", p: "free" }, { t: "Celeste", p: "€20" }])).toEqual(["0 undefined", "20 EUR"]);
    expect(saved([{ t: "Hades", p: "free" }, { t: "Hades", p: "-" }, { t: "Hades", p: "50% off" }])).toEqual(["0 undefined"]);
  });
});
