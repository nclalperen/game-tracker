import type { Identity, LibraryItem } from "./types";
import { cleanSearchTitle, MAX_CRITIC_SCORE, normalizePlatform } from "./normalize";
import { nanoid } from "./uid";

export type Games = { identities: Identity[]; library: LibraryItem[] };

export type MergeOptions = {
  /**
   * What happens to a game that is there already.
   * - `fill`: only its empty fields are filled.
   * - `replace`: every value the source states is taken, the title included.
   * - `refresh`: as `replace`, for a store that knows the play time but not what you
   *   typed. The title, price and status stay and its services are added.
   */
  mode: "fill" | "replace" | "refresh";
  /** The source doesn't say whose games these are, so entries of "you" match as well as those of "everyone". */
  noMembers?: boolean;
  /** Ids of incoming rows whose status is a default and not something the source states. */
  statusUnknown?: ReadonlySet<string>;
};

/**
 * Why a row can't be told apart, so that nothing is written for it.
 * - `numbers`: two or more games of its title have Steam numbers, and the row has none.
 * - `stores`: there are entries in two or more stores, and the row names none.
 * - `copies`: the library holds the game more than once, and two or more copies fit.
 */
export type UnclearReason = "numbers" | "stores" | "copies";

export type MergedGames = Games & {
  /** Games without an entry in the library, also if they had one before. */
  newGames: number;
  /** Games that were. */
  knownGames: number;
  /** New entries for known games: another store or another member. */
  addedEntries: number;
  /** New entries in all, those of new games included. */
  newEntries: number;
  /** Titles of the rows that are joined with another row of the same source. */
  repeated: string[];
  /** Games joined because of their Steam number, although their titles differ. */
  otherTitles: Array<{ title: string; takenAs: string }>;
  /** Rows that fit more than one game or entry. They are in none of the counts. `id` is that of the incoming row. */
  notImported: Array<{ id: string; title: string; reason: UnclearReason }>;
  /** Titles of games that stay without a Steam number, because two or more games of that title have one. */
  withoutNumber: string[];
};

/** Titles are compared without capitals, trademark signs, colons and curly quotes. "Remastered" and the like count. */
function titleKey(title: string): string {
  const plain = title.normalize("NFC").replace(/[\u2018\u2019]/g, "'");
  return (cleanSearchTitle(plain) || plain.trim()).toLowerCase();
}

/** Whether titles differ in more than capitals, accents, spaces and punctuation. */
function differ(a: string, b: string): boolean {
  const letters = (title: string) => titleKey(title).normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "") || title;
  return letters(a) !== letters(b);
}

const platformKey = (platform?: string) => normalizePlatform(platform) ?? platform?.trim().toLowerCase() ?? "";

const memberKey = (member?: string) => member?.trim().toLowerCase() || "everyone";

/** "Epic", "Epic Games" and "Epic Games Store" are one store; "Steam" and "Steam (brother)" are two. */
function storeKey(store?: string): string {
  const text = (store ?? "").toLowerCase().replace(/\.com\b/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return text.replace(/(?: (?:games?|store|launcher|app|library))+$/, "");
}

const isEmpty = (value: unknown) => value == null || value === "" || (Array.isArray(value) && !value.length);

/** Lower is better, compared from left to right. */
function compareRanks(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/**
 * Match incoming games with the library. Returns the rows to save: new ones, and known
 * ones with the incoming values merged in. Nothing that is passed in is changed.
 *
 * A game is recognised by its Steam number, else by title and platform. Where two or more
 * games of one title have Steam numbers, only the number counts. Its entry is the same one
 * if the member is the same and the two don't name different stores. A game that has no
 * entry any more counts as new. Nothing is written for a row that fits more than one.
 */
export function mergeGames(existing: Games, incoming: Games, options: MergeOptions): MergedGames {
  const { mode, noMembers = false, statusUnknown = new Set<string>() } = options;
  const identities = new Map<string, Identity>();
  /** The titles from before the import. */
  const firstTitles = new Map<string, string>();
  const idsByAppid = new Map<number, Set<string>>();
  const idsByTitle = new Map<string, Set<string>>();
  const entriesByIdentity = new Map<string, LibraryItem[]>();
  const incomingIdentities = new Map(incoming.identities.map((identity) => [identity.id, identity]));

  const push = <K, V>(map: Map<K, Set<V>>, key: K, value: V) => {
    const values = map.get(key);
    if (values) values.add(value);
    else map.set(key, new Set([value]));
  };
  const addIdentity = (source: Identity) => {
    const identity = { ...source };
    identities.set(identity.id, identity);
    firstTitles.set(identity.id, identity.title);
    if (identity.appid) push(idsByAppid, identity.appid, identity.id);
    push(idsByTitle, titleKey(identity.title), identity.id);
    return identity;
  };
  const forgetIdentity = ({ id, appid, title }: Identity) => {
    identities.delete(id);
    if (appid) idsByAppid.get(appid)?.delete(id);
    idsByTitle.get(titleKey(title))?.delete(id);
  };
  const addEntry = (source: LibraryItem) => {
    const entry = { ...source };
    const entries = entriesByIdentity.get(entry.identityId);
    if (entries) entries.push(entry);
    else entriesByIdentity.set(entry.identityId, [entry]);
    return entry;
  };
  existing.identities.forEach(addIdentity);
  existing.library.forEach(addEntry);

  const isLive = (id: string) => entriesByIdentity.has(id);
  const samePlatform = (a: Identity, b: Identity) => {
    const [one, other] = [platformKey(a.platform), platformKey(b.platform)];
    return !one || !other || one === other;
  };

  // Which games are apart is settled before the first row is matched, so the order of the rows doesn't matter.
  const named = new Map<string, Set<Identity>>();
  const incomingPlatforms = new Map<string, Set<string>>();
  for (const { identityId } of incoming.library) {
    const game = incomingIdentities.get(identityId);
    if (!game) continue;
    push(named, titleKey(game.title), game);
    push(incomingPlatforms, titleKey(game.title), platformKey(game.platform));
  }
  for (const game of existing.identities) if (isLive(game.id)) push(named, titleKey(game.title), { ...game });

  /** The Steam numbers that games of this title and platform have, here or in the source. */
  const numbersOf = (game: Identity): Set<number> => {
    const games = [...(named.get(titleKey(game.title)) ?? [])];
    return new Set(games.flatMap((other) => (other.appid && samePlatform(game, other) ? [other.appid] : [])));
  };

  /** Whether the platforms fit. A game without one fits none if the source has its title on several. */
  const platformFits = (game: Identity, own: Identity) =>
    samePlatform(game, own) && (platformKey(own.platform) !== "" || (incomingPlatforms.get(titleKey(game.title))?.size ?? 0) < 2);

  /** Games of the same title and platform, either those with an entry or the deleted ones. */
  const namesakes = (game: Identity, live: boolean): Identity[] =>
    [...(idsByTitle.get(titleKey(game.title)) ?? [])]
      .map((id) => identities.get(id)!)
      .filter((own) => isLive(own.id) === live && platformFits(game, own));

  /** The same game, in groups of equally good matches. The best group comes first, and none is empty. */
  const findIdentities = (game: Identity, numbers: Set<number>, live: boolean): Identity[][] => {
    const severalGames = numbers.size > 1;
    // If the title has a single number, a row without one means that game.
    const appid = game.appid ?? (numbers.size === 1 ? [...numbers][0] : undefined);
    const byNumber = [...((appid && idsByAppid.get(appid)) || [])]
      .map((id) => identities.get(id)!)
      .filter((own) => isLive(own.id) === live && platformFits(game, own));
    const sameTitle = namesakes(game, live);
    const withoutNumber = sameTitle.filter((own) => !own.appid);
    const groups = game.appid
      ? [byNumber, severalGames ? [] : withoutNumber]
      : [withoutNumber, byNumber, numbers.size ? [] : sameTitle.filter((own) => own.appid)];
    return groups.filter((group) => group.length);
  };

  /** The entry for a row, or why there is no telling which. Entries of the first of `tiers` count before the others. */
  const findEntry = (row: LibraryItem, tiers: Identity[][]): LibraryItem | UnclearReason | undefined => {
    const store = storeKey(row.accountId);
    const member = memberKey(row.memberId);
    for (const tier of tiers) {
      const fits: Array<{ entry: LibraryItem; store: string; rank: number[] }> = [];
      for (const entry of tier.flatMap(({ id }) => entriesByIdentity.get(id) ?? [])) {
        const entryStore = storeKey(entry.accountId);
        const entryMember = memberKey(entry.memberId);
        const hasService = store && (entry.services ?? []).some((service) => storeKey(service) === store);
        if (member !== entryMember && !(noMembers && (entryMember === "you" || entryMember === "everyone"))) continue;
        if (store && entryStore && store !== entryStore && !hasService) continue;
        fits.push({ entry, store: entryStore, rank: [store === entryStore ? 0 : hasService ? 1 : 2, entryMember === member ? 0 : 1] });
      }
      if (!fits.length) continue;
      fits.sort((a, b) => compareRanks(a.rank, b.rank));
      const [best, second] = fits;
      if (!store && best.store && fits.some((other) => other.store !== best.store)) return "stores";
      return second && !compareRanks(best.rank, second.rank) ? "copies" : best.entry;
    }
    return undefined;
  };

  const newIdentities = new Set<string>();
  const newEntries = new Set<string>();
  const openStatus = new Set<string>();
  /** Fields that already hold a value from this source. The first row that states one wins. */
  const stated = new Set<string>();
  const targets = new Map<number, LibraryItem>();
  const touched = new Set<string>();
  const repeated: Array<{ index: number; title: string }> = [];
  const otherTitles = new Map<string, { title: string; takenAs: string }>();
  const notImported: Array<{ index: number; id: string; title: string; reason: UnclearReason }> = [];
  const withoutNumber = new Set<string>();

  /** Whether an incoming value goes into a field, given what the field shows now. */
  const takes = (id: string, field: string, value: unknown, current: unknown): boolean => {
    if (value === undefined) return false;
    const overwrite = mode !== "fill" && !newEntries.has(id) && !stated.has(`${id} ${field}`);
    if (!isEmpty(current) && !overwrite) return false;
    // A store can say that there is nothing, such as no play time this week.
    if (isEmpty(value) && mode !== "refresh") return false;
    stated.add(`${id} ${field}`);
    return true;
  };

  const mergeEntry = (entry: LibraryItem, identity: Identity, row: LibraryItem) => {
    const { id } = entry;
    const { id: _id, identityId: _identityId, memberId: _memberId, status, price, priceTRY: _oldName, currencyCode, ...rest } = row;
    const { accountId, services, ocScore, ttbMedianMainH, ...plain } = rest;

    for (const [field, value] of Object.entries(plain)) {
      if (takes(id, field, value, entry[field as keyof LibraryItem])) Object.assign(entry, { [field]: value });
    }

    // The two name the same store, or one names none, so only the spelling can differ.
    if (accountId && (!entry.accountId || (mode === "refresh" && storeKey(accountId) === storeKey(entry.accountId)))) {
      entry.accountId = accountId;
    }
    if (mode === "refresh") {
      entry.services = [...new Set([...(entry.services ?? []), ...(services ?? [])])];
    } else if (takes(id, "services", services, entry.services)) {
      entry.services = services;
    }

    if (!statusUnknown.has(row.id) && (openStatus.delete(id) || (mode === "replace" && takes(id, "status", status, entry.status)))) {
      entry.status = status;
    }

    if (mode !== "refresh" && price != null) {
      const samePrice = entry.price === price;
      // Within one source an amount counts before a 0, whatever the order: "free" for one store, 20 for the other.
      const wasFree = entry.price === 0 && price > 0 && (newEntries.has(id) || stated.has(`${id} price`));
      if ((wasFree || takes(id, "price", price, entry.price)) && !samePrice) {
        entry.price = price;
        if (entry.priceTRY != null) entry.priceTRY = price;
        entry.currencyCode = currencyCode;
      } else if (samePrice && currencyCode && (!entry.currencyCode || (mode === "replace" && !newEntries.has(id)))) {
        entry.currencyCode = currencyCode;
      }
    }

    // The app shows the hours and score of the game before those of the entry.
    if (takes(id, "ttbMedianMainH", ttbMedianMainH, identity.ttbMedianMainH ?? entry.ttbMedianMainH)) {
      entry.ttbMedianMainH = ttbMedianMainH;
      if (identity.ttbMedianMainH != null && identity.ttbMedianMainH !== ttbMedianMainH) {
        identity.ttbMedianMainH = ttbMedianMainH;
        identity.ttbSource = "manual";
      }
    }
    // A game has one critic score, so one from Metacritic fills the field too.
    const metacritic = identity.mcScore ?? entry.mcScore;
    const shownScore = metacritic ?? identity.ocScore ?? entry.ocScore;
    if (takes(id, "ocScore", ocScore, shownScore)) {
      entry.ocScore = ocScore;
      if (metacritic != null || (identity.ocScore != null && identity.ocScore !== ocScore)) {
        entry.mcScore = undefined;
        identity.mcScore = null;
        identity.ocScore = ocScore;
        identity.criticScoreSource = "opencritic";
      }
    }
  };

  // Rows that name a store go first, then those with a Steam number. The others then join them, in whatever order they come.
  const order = incoming.library
    .map((row, index) => ({
      // A score that can't be true is no score, for a new game as well as for a known one.
      row: (row.ocScore ?? 0) > MAX_CRITIC_SCORE ? { ...row, ocScore: undefined } : row,
      index,
      last: (storeKey(row.accountId) ? 0 : 2) + (incomingIdentities.get(row.identityId)?.appid ? 0 : 1),
    }))
    .sort((a, b) => a.last - b.last || a.index - b.index);

  // A row that fits two copies goes to the end, as another row may give one of them its Steam number.
  // Once that has happened to all rows that are left, there is no telling them apart.
  let postponed = 0;
  for (let next = order.shift(); next; next = order.shift()) {
    const { row, index } = next;
    const game = incomingIdentities.get(row.identityId);
    if (!game) continue;
    const numbers = numbersOf(game);
    const tiers = findIdentities(game, numbers, true);
    if (game.appid && numbers.size > 1) {
      for (const { id } of namesakes(game, true)) if (!identities.get(id)!.appid) withoutNumber.add(id);
    }
    const [candidates = []] = tiers;
    const found =
      findEntry(row, tiers) ??
      (candidates.length > 1 ? "copies" : !candidates.length && !game.appid && numbers.size > 1 ? "numbers" : undefined);
    if (found === "copies" && postponed < order.length) {
      order.push(next);
      postponed++;
      continue;
    }
    if (typeof found === "string") {
      notImported.push({ index, id: row.id, title: game.title, reason: found });
      continue;
    }
    postponed = 0;
    let entry = found;
    let identity = entry ? identities.get(entry.identityId)! : candidates[0];

    if (!identity) {
      // The details of a deleted game may still be there. The new ones take their place, if only one fits.
      const [gone = []] = findIdentities(game, numbers, false);
      const deleted = gone.length === 1 ? gone[0] : undefined;
      if (deleted) forgetIdentity(deleted);
      const id = deleted?.id ?? (identities.has(game.id) ? `id-${nanoid()}` : game.id);
      identity = addIdentity({ ...game, id });
      newIdentities.add(id);
    } else {
      const takenAs = firstTitles.get(identity.id)!;
      if (game.appid && game.appid === identity.appid && differ(game.title, takenAs)) {
        const pair = { title: game.title, takenAs };
        otherTitles.set(JSON.stringify(pair), pair);
      }
      if (game.appid && !identity.appid) {
        identity.appid = game.appid;
        push(idsByAppid, game.appid, identity.id);
      }
      if (mode === "replace" && !newIdentities.has(identity.id) && takes(identity.id, "title", game.title, identity.title)) {
        identity.title = game.title;
        push(idsByTitle, titleKey(game.title), identity.id);
      }
    }

    if (entry) {
      if (touched.has(entry.id)) repeated.push({ index, title: game.title });
      mergeEntry(entry, identity, row);
    } else {
      entry = addEntry({ ...row, identityId: identity.id });
      newEntries.add(entry.id);
      if (statusUnknown.has(row.id)) openStatus.add(entry.id);
    }
    touched.add(entry.id);
    targets.set(index, entry);
  }

  const library = [...new Set([...targets].sort(([a], [b]) => a - b).map(([, entry]) => entry))];
  const used = new Set(library.map((entry) => entry.identityId));
  return {
    identities: [...used].map((id) => identities.get(id)!),
    library,
    newGames: newIdentities.size,
    knownGames: used.size - newIdentities.size,
    addedEntries: library.filter((entry) => newEntries.has(entry.id) && !newIdentities.has(entry.identityId)).length,
    newEntries: newEntries.size,
    repeated: repeated.sort((a, b) => a.index - b.index).map(({ title }) => title),
    otherTitles: [...otherTitles.values()],
    notImported: notImported.sort((a, b) => a.index - b.index).map(({ index: _index, ...row }) => row),
    withoutNumber: [...withoutNumber].map((id) => firstTitles.get(id)!),
  };
}
