import { describe, expect, it } from "vitest";
import { criticScoreOf, mergeGames, playTimeOf, readCSV, rowsToEntities, type Games, type MergeOptions } from "../src";

describe("numbers that can be true", () => {
  it.each([
    [1, 1], [0.5, 1], [72.4, 72], [84.6, 85], [100, 100], [100.4, 100],
    [0, null], [-0.4, null], [0.4, null], [-1, null], [100.5, null], [105, null], [1000, null],
    [NaN, null], [Infinity, null], [null, null], [undefined, null],
  ])("reads %s as the critic score %s", (value, score) => {
    expect(criticScoreOf(value)).toBe(score);
  });

  it.each([
    [0.04, 0.04], [7.5, 7.5], [100000, 100000],
    [0, null], [-1, null], [NaN, null], [Infinity, null], [null, null], [undefined, null],
  ])("reads %s as the play time %s", (value, hours) => {
    expect(playTimeOf(value)).toBe(hours);
  });
});

const map = { title: "title", ocScore: "score", ttbMedianMainH: "hours" };
/** The cells of a file, and the score and hours that are saved. */
const CELLS: Array<[score: string, hours: string, saved: [number | undefined, number | undefined]]> = [
  ["0", "0", [0, 0]],
  ["61", "12h", [61, 12]],
  ["8.5", "11:30", [8.5, 11.5]],
  ["85%", "0h", [85, 0]],
  ["84.6", "100000", [84.6, 100000]],
  ["100", "", [100, undefined]],
  ["100.4", "7.5", [undefined, 7.5]],
  ["101", "20", [undefined, 20]],
  ["1000", "-1", [undefined, undefined]],
  ["-1", "abc", [undefined, undefined]],
  ["8.5/10", "n/a", [undefined, undefined]],
];
const titleOf = (at: number) => `Game ${at}`;
const asText = CELLS.map(([score, hours], at) => ({ title: titleOf(at), score, hours }));
const number = (text: string) => (text.trim() && !Number.isNaN(Number(text)) ? Number(text) : text);
const FILES: Record<string, () => Record<string, string>[]> = {
  CSV: () => readCSV(["title,score,hours", ...asText.map((row) => `${row.title},${row.score},${row.hours}`)].join("\n")),
  // JSON files can hold numbers.
  JSON: () => JSON.parse(JSON.stringify(asText.map((row) => ({ ...row, score: number(row.score), hours: number(row.hours) })))),
};

const none: Games = { identities: [], library: [] };
const merge = (existing: Games, rows: Record<string, string>[], mode: MergeOptions["mode"]) =>
  mergeGames(existing, rowsToEntities(rows, map), { mode });
/** The score and hours of each game, those of the game before those of its entry, as the app shows them. */
const saved = ({ identities, library }: Games) =>
  Object.fromEntries(library.map((entry) => {
    const game = identities.find(({ id }) => id === entry.identityId)!;
    return [game.title, [game.ocScore ?? entry.ocScore, game.ttbMedianMainH ?? entry.ttbMedianMainH]];
  }));

describe.each(Object.keys(FILES))("the scores and hours of a %s file", (kind) => {
  const rows = FILES[kind]();

  it("saves no score above 100 for a new game, and the rest as before", () => {
    expect(saved(merge(none, rows, "fill"))).toEqual(Object.fromEntries(CELLS.map(([, , values], at) => [titleOf(at), values])));
  });

  it("keeps a known game's score if the file's is above 100", () => {
    const existing: Games = {
      identities: CELLS.map((_, at) => ({ id: `g${at}`, title: titleOf(at), platform: "PC", ocScore: 80, criticScoreSource: "opencritic", ttbMedianMainH: 33 })),
      library: CELLS.map((_, at) => ({ id: `e${at}`, identityId: `g${at}`, memberId: "everyone", status: "Backlog", ocScore: 80, ttbMedianMainH: 33 })),
    };
    expect(saved(merge(existing, rows, "replace"))).toEqual(
      Object.fromEntries(CELLS.map(([, , [score, hours]], at) => [titleOf(at), [score ?? 80, hours ?? 33]])),
    );
    expect(Object.values(saved(merge(existing, rows, "fill")))).toEqual(CELLS.map(() => [80, 33]));
  });

  it("names each score above 100", () => {
    const { library, notUnderstood } = rowsToEntities([...rows, { title: "Twice", score: "101" }], map);
    expect(notUnderstood).toEqual([
      { field: "ocScore", value: "100.4", count: 1, rowIds: [library[6].id] },
      { field: "ocScore", value: "101", count: 2, rowIds: [library[7].id, library[11].id] },
      { field: "ocScore", value: "1000", count: 1, rowIds: [library[8].id] },
    ]);
  });
});

it("takes the score of another row of the same game", () => {
  const rows = [{ title: "Game", score: "120" }, { title: "Game", score: "64" }];
  expect(saved(merge(none, rows, "fill"))).toEqual({ Game: [64, undefined] });
});

it("leaves a wrong score that is saved already, and the rows it is given", () => {
  const existing: Games = {
    identities: [{ id: "g", title: "Game", platform: "PC", ocScore: 105 }],
    library: [{ id: "e", identityId: "g", memberId: "everyone", status: "Backlog", ocScore: 105 }],
  };
  const incoming = rowsToEntities([{ title: "Game", score: "1000", hours: "9" }], map);
  expect(saved(mergeGames(existing, incoming, { mode: "replace" }))).toEqual({ Game: [105, 9] });
  expect(incoming.library[0].ocScore).toBe(1000);
});
