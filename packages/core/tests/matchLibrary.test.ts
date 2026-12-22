import { describe, expect, it } from "vitest";
import { mergeGames, type Games, type MergeOptions } from "../src/matchLibrary";
import type { Identity, LibraryItem } from "../src/types";

type Entry = Partial<LibraryItem> & { game: Partial<Identity> & { title: string } };

/** Builds games the way the importers do: rows of one title, platform and Steam number share an identity. */
function games(prefix: string, ...entries: Entry[]): Games {
  const identities = new Map<string, Identity>();
  const library = entries.map(({ game, ...item }, index) => {
    const key = `${game.title.toLowerCase()} ${game.platform ?? "PC"} ${game.appid ?? ""}`;
    if (!identities.has(key)) identities.set(key, { id: `${prefix}-game${index}`, platform: "PC", ...game });
    return { id: `${prefix}${index}`, identityId: identities.get(key)!.id, memberId: "everyone", status: "Backlog", ...item } as LibraryItem;
  });
  return { identities: [...identities.values()], library };
}

/** The library after the rows to save are put into it. */
function save(own: Games, merged: Games): Games {
  const put = <T extends { id: string }>(rows: T[], changed: T[]) => [
    ...new Map([...rows, ...changed].map((row) => [row.id, row])).values(),
  ];
  return { identities: put(own.identities, merged.identities), library: put(own.library, merged.library) };
}

const run = (own: Games, incoming: Games, options: Partial<MergeOptions> = {}) =>
  mergeGames(own, incoming, { mode: "fill", ...options });
const none = games("none");

/** The same games in the same order, but with the ids the other way round. No result may depend on them. */
function swapIds({ identities, library }: Games): Games {
  const mirror = (ids: string[]) => new Map(ids.map((id, index) => [id, ids[ids.length - 1 - index]]));
  const gameIds = mirror(identities.map(({ id }) => id).sort());
  const entryIds = mirror(library.map(({ id }) => id).sort());
  return {
    identities: identities.map((game) => ({ ...game, id: gameIds.get(game.id)! })),
    library: library.map((row) => ({ ...row, id: entryIds.get(row.id)!, identityId: gameIds.get(row.identityId)! })),
  };
}
const ID_ORDERS = [["ids in order", (own: Games) => own], ["ids swapped", swapIds]] as const;
const MODES = ["fill", "replace"] as const;
const CASES = ID_ORDERS.flatMap(([name, ids]) => MODES.map((mode) => [name, mode, ids] as const));

/** What someone sees of each entry. */
const show = ({ identities, library }: Games) =>
  library.map((row) => {
    const game = identities.find(({ id }) => id === row.identityId)!;
    return [game.title, game.appid ?? null, row.accountId ?? null, row.status, row.price ?? null, row.playtimeForeverMin ?? null];
  });

describe("which games are the same", () => {
  it.each<[string, Entry["game"], Entry["game"], boolean]>([
    ["capitals, ™ and colons", { title: "NieR:Automata™" }, { title: "NIER Automata" }, true],
    ["a curly quote", { title: "Assassin’s Creed" }, { title: "Assassin's Creed" }, true],
    ["another edition", { title: "Dark Souls" }, { title: "Dark Souls: Remastered" }, false],
    ["another platform", { title: "Hades" }, { title: "Hades", platform: "Switch" }, false],
    ["a Steam number under another title", { title: "Mirror's Edge Catalyst", appid: 7 }, { title: "Mirrors Edge 2", appid: 7 }, true],
    ["a Steam number on one side", { title: "Hades" }, { title: "Hades", appid: 7 }, true],
    ["one title with two Steam numbers", { title: "Prey", appid: 3970 }, { title: "Prey", appid: 480490 }, false],
    ["a Steam number on another platform", { title: "Hades", appid: 7 }, { title: "Hades", appid: 7, platform: "Switch" }, false],
  ])("%s", (_name, mine, theirs, same) => {
    const merged = run(games("own", { game: mine }), games("new", { game: theirs }));
    expect([merged.newGames, merged.knownGames]).toEqual(same ? [0, 1] : [1, 0]);
  });

  it("never takes over an identity that has the same id", () => {
    const own = games("own", { game: { title: "Hades", appid: 8 } });
    const incoming = games("new", { game: { title: "Hades", appid: 7 } });
    incoming.identities[0].id = incoming.library[0].identityId = own.identities[0].id;
    expect(save(own, run(own, incoming)).identities.map(({ appid }) => appid)).toEqual([8, 7]);
  });
});

describe("games that are easily taken for one another", () => {
  const prey = { game: { title: "Prey", appid: 3970 }, status: "Beaten", price: 5 } as const;
  const newPrey = { game: { title: "Prey", appid: 480490 }, status: "Playing", price: 20 } as const;

  it.each(["fill", "replace"] as const)("keeps two Steam numbers of one title apart (%s)", (mode) => {
    const together = run(none, games("new", prey, newPrey), { mode });
    const first = run(none, games("a", prey), { mode });
    const inTurn = save(first, run(first, games("b", newPrey), { mode }));
    expect(together).toMatchObject({ newGames: 2, repeated: [], otherTitles: [] });
    for (const saved of [together, inTurn]) {
      expect(saved.library.map(({ status, price }) => [status, price])).toEqual([["Beaten", 5], ["Playing", 20]]);
      const again = run(saved, games("again", newPrey, prey), { mode });
      expect(again.newEntries).toBe(0);
      const after = save(saved, again);
      expect([after.identities, after.library]).toEqual([saved.identities, saved.library]);
    }
  });

  const linkless = { game: { title: "PREY" }, status: "Abandoned", price: 25 } as const;
  const skipped = [{ title: "PREY", reason: "numbers" }];

  it.each(CASES)("writes a row without a number into neither of two games (%s, %s)", (_name, mode, ids) => {
    const own = ids(games("own", prey, newPrey));
    const alone = run(own, games("new", linkless), { mode });
    expect(alone).toMatchObject({ library: [], identities: [], newGames: 0, knownGames: 0, newEntries: 0, notImported: skipped });
    // The same if one belongs to Bob and one to Ann.
    own.library.forEach((row, index) => (row.memberId = ["Bob", "Ann"][index]));
    expect(run(own, games("new", linkless), { mode, noMembers: true })).toMatchObject({ library: [], notImported: skipped });
  });

  it.each(CASES)("leaves it out wherever it stands in a file with both (%s, %s)", (_name, mode, ids) => {
    const files = [[linkless, prey, newPrey], [prey, linkless, newPrey], [newPrey, prey, { ...linkless, accountId: "Steam" }]];
    for (const file of files) {
      const first = run(none, ids(games("new", ...file)), { mode });
      expect(show(first).sort()).toEqual([["Prey", 3970, null, "Beaten", 5, null], ["Prey", 480490, null, "Playing", 20, null]]);
      expect(first).toMatchObject({ newGames: 2, repeated: [], notImported: skipped, withoutNumber: [] });
      const again = run(first, ids(games("again", ...file)), { mode });
      expect(again).toMatchObject({ newEntries: 0, notImported: skipped });
      expect(save(first, again)).toEqual({ identities: first.identities, library: first.library });
    }
  });

  it.each(CASES)("still joins it with the only game of that title (%s, %s)", (_name, mode, ids) => {
    for (const file of [[linkless, prey], [prey, linkless], [{ ...linkless, accountId: "Steam" }, prey]]) {
      const first = run(none, ids(games("new", ...file)), { mode });
      expect(first).toMatchObject({ newGames: 1, newEntries: 1, notImported: [] });
      expect(first.identities[0].appid).toBe(3970);
    }
    // Also if you renamed the game in the app.
    const renamed = ids(games("own", { game: { title: "My Prey", appid: 3970 }, price: 5 }));
    expect(run(renamed, games("new", prey, linkless), { mode })).toMatchObject({ newGames: 0, knownGames: 1, newEntries: 0, notImported: [] });
  });

  it.each(CASES)("keeps your game without a number beside two with one (%s, %s)", (_name, mode, ids) => {
    const mine = { game: { title: "Prey" }, status: "Abandoned", price: 7 } as const;
    for (const both of [[prey, newPrey], [newPrey, prey]]) {
      const own = games("own", mine);
      const steam = both.map(({ game }) => ({ game, accountId: "steam", status: "Owned" as const, playtimeForeverMin: game.appid }));
      for (const [entries, options] of [[both, { mode }], [steam, { mode: "refresh", noMembers: true }]] as const) {
        const merged = run(own, ids(games("new", ...entries)), options);
        expect(merged).toMatchObject({ newGames: 2, knownGames: 0, addedEntries: 0, withoutNumber: ["Prey"], notImported: [] });
        const saved = ids(save(own, merged));
        expect(show(saved)[0]).toEqual(["Prey", null, null, "Abandoned", 7, null]);
        expect(show(merged).map(([, appid, , , price, hours]) => [appid, price ?? hours])).toEqual(
          entries.map((row) => [row.game.appid, "price" in row ? row.price : row.playtimeForeverMin]),
        );
        // Both sources once more change nothing.
        for (const [again, how] of [[[mine], { mode }], [entries, options]] as const) {
          const after = run(saved, ids(games("again", ...again)), how);
          expect(after).toMatchObject({ newEntries: 0, notImported: [] });
          expect(show(save(saved, after))).toEqual(show(saved));
        }
      }
    }
  });

  it("does not count deleted games and rows that are not imported", () => {
    const deleted = { ...games("own", prey), library: [] };
    const file = games("new", newPrey, linkless);
    expect(run(deleted, file)).toMatchObject({ newGames: 1, notImported: [] });
    const unticked = games("new", prey, newPrey, linkless);
    unticked.library.shift();
    expect(run(none, unticked)).toMatchObject({ newGames: 1, notImported: [] });
  });

  it.each(ID_ORDERS)("takes the place of no deleted game if two fit (%s)", (_name, ids) => {
    const deleted = { ...ids(games("own", prey, newPrey)), library: [] };
    const merged = run(deleted, games("new", linkless));
    expect(merged).toMatchObject({ newGames: 1, notImported: [], identities: [{ id: "new-game0" }] });
  });

  it.each([["PC first", ["PC", "Switch"]], ["Switch first", ["Switch", "PC"]]])("gives a game without a platform to neither of two (%s)", (_name, platforms) => {
    const own = games("own", { game: { title: "Hades", platform: undefined }, price: 7 });
    const merged = run(own, games("new", ...platforms.map((platform) => ({ game: { title: "Hades", platform } }))));
    expect(merged).toMatchObject({ newGames: 2, knownGames: 0, repeated: [] });
    expect(run(own, games("new", { game: { title: "Hades" } }))).toMatchObject({ newGames: 0, knownGames: 1 });
  });

  it.each(["fill", "replace"] as const)("compares titles with the one from before the import (%s)", (mode) => {
    const [reach, halo3] = ["Halo: Reach", "Halo 3"].map((title) => ({ game: { title, appid: 976730 } }));
    const merged = run(games("own", reach), games("new", halo3, reach), { mode });
    expect(merged.otherTitles).toEqual([{ title: "Halo 3", takenAs: "Halo: Reach" }]);
  });

  it("names games that one Steam number joins under different titles", () => {
    const [reach, halo3] = ["Halo: Reach", "Halo 3"].map((title) => ({ game: { title, appid: 976730 } }));
    const pair = { title: "Halo 3", takenAs: "Halo: Reach" };
    expect(run(none, games("new", reach, halo3))).toMatchObject({ newGames: 1, repeated: ["Halo 3"], otherTitles: [pair] });
    expect(run(games("own", reach), games("new", halo3))).toMatchObject({ knownGames: 1, repeated: [], otherTitles: [pair] });
    const spelling = run(games("own", { game: { title: "NieR:Automata™", appid: 7 } }), games("new", { game: { title: "Nier-Automata", appid: 7 } }));
    expect(spelling.otherTitles).toEqual([]);
  });

  it("counts a deleted game as new and takes the new details", () => {
    const deleted = { ...games("own", { game: { title: "Halo: Reach", appid: 976730, ttbMedianMainH: 9 } }), library: [] };
    const merged = run(deleted, games("new", { game: { title: "Halo 3", appid: 976730 } }));
    expect(merged).toMatchObject({ newGames: 1, knownGames: 0, addedEntries: 0, otherTitles: [] });
    expect(merged.identities).toEqual([{ id: "own-game0", platform: "PC", title: "Halo 3", appid: 976730 }]);
  });
});

describe("which entries are the same", () => {
  const hades = { title: "Hades" };

  it.each(CASES)("keeps two stores of one file apart, and leaves out a row that names neither (%s, %s)", (_name, mode, ids) => {
    const rows: Entry[] = [{ game: hades, accountId: "Steam" }, { game: hades, accountId: "Epic" }];
    const storeless: Entry = { game: hades, price: 5 };
    for (const file of [[storeless, ...rows], [rows[0], storeless, rows[1]], [...rows, storeless]]) {
      const first = run(none, ids(games("new", ...file)), { mode });
      expect(show(first)).toEqual([["Hades", null, "Steam", "Backlog", null, null], ["Hades", null, "Epic", "Backlog", null, null]]);
      expect(first).toMatchObject({ newGames: 1, newEntries: 2, repeated: [], notImported: [{ title: "Hades", reason: "stores" }] });
      expect(save(first, run(first, games("again", ...file), { mode }))).toEqual({ identities: first.identities, library: first.library });
    }
  });

  it.each(CASES)("does not put a row without a store into one of two (%s, %s)", (_name, mode, ids) => {
    const own = ids(games("own", { game: hades, accountId: "Steam" }, { game: hades, accountId: "Epic", memberId: "you" }));
    const row = games("new", { game: hades, price: 7, status: "Beaten" });
    const merged = run(own, row, { mode, noMembers: true });
    expect(merged).toMatchObject({ identities: [], library: [], newGames: 0, knownGames: 0, notImported: [{ id: "new0", title: "Hades", reason: "stores" }] });
    // One without a store is the better match for it.
    const withOwn = ids(games("own", { game: hades, accountId: "Steam" }, { game: hades }, { game: hades, accountId: "Epic" }));
    expect(show(run(withOwn, row, { mode }))).toEqual([["Hades", null, null, mode === "fill" ? "Backlog" : "Beaten", 7, null]]);
  });

  it.each(CASES)("writes nothing for a game that is there twice (%s, %s)", (_name, mode, ids) => {
    const file = games("new", { game: { ...hades, appid: 7 }, price: 7 }, { game: hades, accountId: "GOG" });
    const twice = games("own", { game: hades }, { game: { ...hades, title: "HADES" } });
    twice.identities.push({ ...twice.identities[0], id: "own-other" });
    twice.library[1].identityId = "own-other";
    const merged = run(ids(twice), file, { mode });
    expect(merged).toMatchObject({ library: [], notImported: [{ title: "Hades", reason: "copies" }, { title: "Hades", reason: "copies" }] });
    const sameEntry = ids(games("own", { game: hades, price: 1 }, { game: hades, price: 2 }));
    expect(run(sameEntry, games("new", { game: hades, price: 7 }), { mode })).toMatchObject({ library: [], notImported: [{ reason: "copies" }] });
  });

  it("lets the row that settles which copy is meant go first, wherever it stands", () => {
    const twice = games("own", { game: hades, memberId: "Bob" }, { game: { title: "Hades™" }, accountId: "Steam" });
    const numbered = { ...hades, appid: 7 };
    const [steam, epic] = ["Steam", "Epic"].map((accountId) => ({ game: numbered, accountId }));
    for (const file of [[steam, epic], [epic, steam]]) {
      const merged = run(twice, games("new", ...file));
      expect(merged).toMatchObject({ knownGames: 1, addedEntries: 1, notImported: [] });
      expect(merged.identities).toEqual([{ ...twice.identities[1], appid: 7 }]);
    }
  });

  it("knows a store by its other spellings", () => {
    const own = games("own", { game: hades, accountId: "epic" });
    expect(run(own, games("new", { game: hades, accountId: "Epic Games Store" })).library).toEqual(own.library);
    expect(run(own, games("new", { game: hades, accountId: "Epic (brother)" })).addedEntries).toBe(1);
  });

  it("keeps members apart, unless the source has none", () => {
    const own = games("own", { game: hades, memberId: "you" });
    const file = games("new", { game: hades });
    expect(run(own, file)).toMatchObject({ knownGames: 1, addedEntries: 1 });
    expect(run(own, file, { noMembers: true })).toMatchObject({ knownGames: 1, addedEntries: 0 });
  });

  it.each(["fill", "replace", "refresh"] as const)("leaves another member's entry alone (%s)", (mode) => {
    const own = games("own", { game: hades, memberId: "Bob" });
    const merged = run(own, games("new", { game: hades, playtimeForeverMin: 600 }), { mode, noMembers: true });
    expect(merged).toMatchObject({ newGames: 0, knownGames: 1, addedEntries: 1, newEntries: 1 });
    const saved = save(own, merged);
    expect(saved.library).toEqual([own.library[0], expect.objectContaining({ memberId: "everyone", playtimeForeverMin: 600 })]);
    expect(run(saved, games("again", { game: hades, playtimeForeverMin: 600 }), { mode, noMembers: true }).newEntries).toBe(0);
  });
});

describe("what a known game keeps", () => {
  const own = () => games("own", { game: { title: "Hades", appid: 7 }, status: "Beaten", price: 9, priceTRY: 9, currencyCode: "EUR" });
  const file = () =>
    games("new", { game: { title: "HADES™", appid: 7 }, status: "Playing", price: 12, currencyCode: "USD", accountId: "GOG", playtimeForeverMin: 60 });

  it("fills only what is empty", () => {
    const merged = run(own(), file());
    expect(merged.identities).toEqual(own().identities);
    expect(merged.library).toEqual([{ ...own().library[0], accountId: "GOG", playtimeForeverMin: 60 }]);
  });

  it("takes the values of the source when asked", () => {
    const merged = run(own(), file(), { mode: "replace" });
    expect(merged.identities[0].title).toBe("HADES™");
    expect(merged.library[0]).toMatchObject({ id: "own0", status: "Playing", price: 12, priceTRY: 12, currencyCode: "USD" });
    const unknown = run(own(), file(), { mode: "replace", statusUnknown: new Set(["new0"]) });
    expect(unknown.library[0].status).toBe("Beaten");
  });

  it("does not put a currency next to a different price", () => {
    const mine = games("own", { game: { title: "Hades" }, price: 9 });
    const price = (amount: number, mode: "fill" | "replace") =>
      run(mine, games("new", { game: { title: "Hades" }, price: amount, currencyCode: "USD" }), { mode }).library[0];
    expect(price(12, "fill").currencyCode).toBeUndefined();
    expect(price(9, "fill").currencyCode).toBe("USD");
    const taken = run(own(), games("new", { game: { title: "Hades" }, price: 12 }), { mode: "replace" }).library[0];
    expect([taken.price, taken.currencyCode]).toEqual([12, undefined]);
  });

  it("shows the file's hours and score even if a look-up found others", () => {
    const mine = games("own", { game: { title: "Hades", ttbMedianMainH: 20, mcScore: 93 } });
    const theirs = games("new", { game: { title: "Hades" }, ttbMedianMainH: 25, ocScore: 88 });
    expect(run(mine, theirs)).toMatchObject(mine);
    const merged = run(mine, theirs, { mode: "replace" });
    expect(merged.identities[0]).toMatchObject({ ttbMedianMainH: 25, ttbSource: "manual", mcScore: null, ocScore: 88 });
  });

  it("takes only the play time from a store", () => {
    const steam = games("steam", {
      game: { title: "Hades (2020)", appid: 7 }, status: "Owned", accountId: "steam", services: ["Steam"], playtimeForeverMin: 90, playtimeTwoWeeksMin: null,
    });
    const mine = own();
    Object.assign(mine.library[0], { memberId: "you", accountId: "Steam", services: ["Family"], playtimeForeverMin: 5, playtimeTwoWeeksMin: 5 });
    const merged = run(mine, steam, { mode: "refresh", noMembers: true });
    expect(merged.identities).toEqual(mine.identities);
    expect(merged.library).toEqual([
      { ...mine.library[0], accountId: "steam", services: ["Family", "Steam"], playtimeForeverMin: 90, playtimeTwoWeeksMin: null },
    ]);
  });

  it("changes nothing that was passed in", () => {
    const [mine, theirs] = [own(), file()];
    run(mine, theirs, { mode: "replace" });
    expect([mine, theirs]).toEqual([own(), file()]);
  });
});
