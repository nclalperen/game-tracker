import type { Identity, LibraryItem } from "./types";
import { cleanSearchTitle, normalizePlatform } from "./normalize";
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
function compareRanks(a: Array<string | number>, b: Array<string | number>): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/**
 * Match incoming games with the library. Returns the rows to save: new ones, and known
 * ones with the incoming values merged in. Nothing that is passed in is changed.
 *
 * A game is recognised by its Steam number, else by title and platform. Its entry is the
 * same one if the member is the same and the two don't name different stores. A game that
 * has no entry any more counts as new.
 */
export function mergeGames(existing: Games, incoming: Games, options: MergeOptions): MergedGames {
  const { mode, noMembers = false, statusUnknown = new Set<string>() } = options;
  const identities = new Map<string, Identity>();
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

  /** The same game, best match first. */
  const findIdentities = (game: Identity): Identity[] => {
    const byNumber = game.appid ? [...(idsByAppid.get(game.appid) ?? [])] : [];
    const byTitle = [...(idsByTitle.get(titleKey(game.title)) ?? [])].filter((id) => {
      // Two Steam numbers mean two games, even if they share a name.
      const appid = identities.get(id)!.appid;
      return !appid || !game.appid || appid === game.appid;
    });
    const platform = platformKey(game.platform);
    return [...new Set([...byNumber.sort(), ...byTitle.sort()])]
      .map((id) => identities.get(id)!)
      .filter((identity) => {
        const other = platformKey(identity.platform);
        return !platform || !other || platform === other;
      });
  };

  const findEntry = (row: LibraryItem, game: Identity, candidates: Identity[]): LibraryItem | undefined => {
    const store = storeKey(row.accountId);
    const member = memberKey(row.memberId);
    let best: { entry: LibraryItem; rank: Array<string | number> } | undefined;
    for (const identity of candidates) {
      for (const entry of entriesByIdentity.get(identity.id) ?? []) {
        const entryStore = storeKey(entry.accountId);
        const entryMember = memberKey(entry.memberId);
        const sameStore = store === entryStore || (entry.services ?? []).some((service) => store && storeKey(service) === store);
        if (member !== entryMember && !(noMembers && (entryMember === "you" || entryMember === "everyone"))) continue;
        if (!sameStore && store && entryStore) continue;
        const rank = [
          game.appid && identity.appid === game.appid ? 0 : 1,
          sameStore ? 0 : 1,
          entryMember === member ? 0 : 1,
          // The rest only makes sure that the same rows always find the same entries.
          entryStore,
          entry.id,
        ];
        if (!best || compareRanks(rank, best.rank) < 0) best = { entry, rank };
      }
    }
    return best?.entry;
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
      if (takes(id, "price", price, entry.price) && !samePrice) {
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
      row,
      index,
      last: (storeKey(row.accountId) ? 0 : 2) + (incomingIdentities.get(row.identityId)?.appid ? 0 : 1),
    }))
    .sort((a, b) => a.last - b.last || a.index - b.index);

  for (const { row, index } of order) {
    const game = incomingIdentities.get(row.identityId);
    if (!game) continue;
    const matches = findIdentities(game);
    const candidates = matches.filter(({ id }) => entriesByIdentity.has(id));
    let entry = findEntry(row, game, candidates);
    let identity = entry ? identities.get(entry.identityId)! : candidates[0];

    if (!identity) {
      // The details of a deleted game may still be there. The new ones take their place.
      const deleted = matches[0];
      if (deleted) forgetIdentity(deleted);
      const id = deleted?.id ?? (identities.has(game.id) ? `id-${nanoid()}` : game.id);
      identity = addIdentity({ ...game, id });
      newIdentities.add(id);
    } else {
      if (game.appid && game.appid === identity.appid && differ(game.title, identity.title)) {
        const pair = { title: game.title, takenAs: identity.title };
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
  };
}
