import { describe, it, expect } from "vitest";
import { parseCSV, toCSV } from "../src/csv";

describe("csv roundtrip", () => {
  it("parses and serializes simple CSV", () => {
    const csv = "Title,Platform,Status\nHades,PC,Backlog\n";
    const rows = parseCSV(csv);
    expect(rows).toEqual([{ Title: "Hades", Platform: "PC", Status: "Backlog" }]);

    const out = toCSV(rows);
    expect(out.trim()).toContain("Title,Platform,Status");
    expect(out.trim()).toContain("Hades,PC,Backlog");
  });
});

describe("parseCSV", () => {
  const titles = (csv: string) => parseCSV(csv).map((row) => row.Title);

  it.each([
    ["one", ["Assassin's Creed", "Hades", "Celeste"]],
    ["two", ["Assassin's Creed", "Hades", "Baldur's Gate 3", "Celeste"]],
    ["one at the start", ["'Splosion Man", "Hades", "Ridin'"]],
    ["one inch sign", ['The 7" Record', "Hades"]],
  ])("keeps every row with %s in a title", (_name, expected) => {
    expect(titles(["Title,Price", ...expected.map((title) => `${title},"19,99"`)].join("\r\n"))).toEqual(expected);
  });

  it("reads quoted cells with delimiters, line breaks and doubled quotes", () => {
    expect(parseCSV('Title,Notes\n"Say ""Hi"", World","two\nlines"\n')).toEqual([
      { Title: 'Say "Hi", World', Notes: "two\nlines" },
    ]);
  });

  it("reads files that quote with apostrophes", () => {
    expect(parseCSV("'Title','Price'\n'Hello, World','5'\n'Assassin''s Creed','6'\n")).toEqual([
      { Title: "Hello, World", Price: "5" },
      { Title: "Assassin's Creed", Price: "6" },
    ]);
  });

  it("reads a semicolon file from Excel", () => {
    expect(parseCSV("\uFEFFTitle;Price;Currency\r\nTom Clancy's The Division;1.299,90;TL\r\n\r\nHades;35,99;\u20ac")).toEqual([
      { Title: "Tom Clancy's The Division", Price: "1.299,90", Currency: "TL" },
      { Title: "Hades", Price: "35,99", Currency: "\u20ac" },
    ]);
  });

  it("names cells beyond the headings and leaves out empty rows", () => {
    expect(parseCSV("Title,\nHades,1,2\n , \n")).toEqual([{ Title: "Hades", column_2: "1", column_3: "2" }]);
  });
});
