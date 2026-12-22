import { Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Identity, LibraryItem, Status } from "@tracker/core";
import { db, getPriceCurrency } from "@/db";
import { isMissingKeyError } from "@/state/apiKeys";
import { isSourceRefused } from "@/utils/sourceErrors";
import { resetSteamUser } from "./detailsModule";
import { criticScores, hoursToBeat, type Row, type SavedGame } from "./rows";
import { nextStatus, saveSteamPlaytime, type SteamPlaytime } from "./steamSync";

export type Draft = {
  status: Status;
  price: number | null;
  currency: string;
  hours: number | null;
  openCritic: number | null;
  metacritic: number | null;
  /** As typed: a number or the address of a store page. */
  appid: string;
  /** The number of the cover at IGDB. It has no field of its own. */
  cover: string;
};

type HoursSource = Identity["ttbSource"];

/** What a look-up found for one field. A price brings its currency. */
export type Found = { values: Partial<Draft>; says: string; hoursSource?: HoursSource };

/**
 * The price and its currency, which are one pair. A key is there once that field was touched in this window.
 * Whatever the person types or picks makes the pair as shown theirs.
 */
type Money = {
  price?: number | null;
  currency?: string;
  /** The person picked the currency, so it did not come with Steam's price. */
  picked?: boolean;
  /** Only while both are exactly what Steam gave: the pair from before, for when the app ID changes. */
  beforeSteam?: Money;
};

type Edit = {
  /** Only what was changed in this window. Every other field shows the saved game. */
  changes: Partial<Omit<Draft, "price" | "currency">>;
  money: Money;
  /** Where changed hours come from. */
  hoursSource: HoursSource;
  /** Found values that stand beside a filled field. */
  found: Partial<Record<keyof Draft, Found>>;
  /** Playtime from Steam, waiting for Save. */
  steam: SteamPlaytime | null;
  /** Only while the status is the one Steam suggested: the changed one from before, if there was one. */
  beforeSteamStatus: { status?: Status } | null;
};

const NO_EDIT: Edit = {
  changes: {},
  money: {},
  hoursSource: "manual",
  found: {},
  steam: null,
  beforeSteamStatus: null,
};

function savedDraft(row: SavedGame, usualCurrency: string): Draft {
  return {
    status: row.status,
    price: row.price ?? null,
    // Only a new price takes the usual currency. A saved price without one stays that way until the person says.
    currency: row.currencyCode ?? (row.price == null ? usualCurrency : ""),
    hours: hoursToBeat(row),
    ...criticScores(row),
    appid: row.identity?.appid ? String(row.identity.appid) : "",
    cover: row.identity?.igdbCoverId ?? "",
  };
}

const keysOf = <T extends object>(values: T) => Object.keys(values) as Array<keyof T>;
const isSame = (draft: Draft, values: Partial<Draft>) => keysOf(values).every((key) => draft[key] === values[key]);

function toForm(base: Draft, { changes, money }: Edit): Draft {
  const { price = base.price, currency = base.currency } = money;
  return { ...base, ...changes, price, currency };
}

/** Puts values into the form, typed ones unless they are `found`. One that equals the saved one is no change. */
function withValues(prev: Edit, base: Draft, { price, currency, ...values }: Partial<Draft>, found?: Found): Edit {
  const next = { ...prev, changes: { ...prev.changes, ...values }, money: { ...prev.money } };
  for (const key of keysOf(values)) if (next.changes[key] === base[key]) delete next.changes[key];
  if ("hours" in values) next.hoursSource = found ? found.hoursSource : "manual";
  if ("status" in values) {
    const { status } = prev.changes;
    next.beforeSteamStatus = found ? (prev.beforeSteamStatus ?? (status ? { status } : {})) : null;
  }
  if (found && price !== undefined) {
    next.money = { price, currency, beforeSteam: prev.money.beforeSteam ?? prev.money };
  } else if (price !== undefined || currency !== undefined) {
    if (price !== undefined) next.money.price = price;
    if (currency !== undefined) Object.assign(next.money, { currency, picked: currency !== "" });
    delete next.money.beforeSteam;
  }
  return next;
}

export function parseAppId(input: string): number | null {
  const match = input.trim().match(/^(\d+)$|store\.steampowered\.com\/app\/(\d+)/i);
  return match ? Number(match[1] ?? match[2]) : null;
}

/** The state of the edit window. Nothing reaches the database before `save`. */
export function useEditing(row: Row) {
  const [saved, setSaved] = useState<SavedGame>(row);
  const [usualCurrency, setUsualCurrency] = useState("");
  const [edit, setEdit] = useState(NO_EDIT);

  // The page's copy of the game can be older than what a background look-up saved.
  const { id, identityId } = row;
  useEffect(() => {
    let cancelled = false;
    void Promise.all([db.library.get(id), db.identities.get(identityId), getPriceCurrency()]).then(
      ([entry, identity, currency]) => {
        if (cancelled) return;
        if (entry) setSaved({ ...entry, identity });
        if (currency) setUsualCurrency(currency);
      },
      (error) => console.error("Failed to read the game again", error),
    );
    return () => {
      cancelled = true;
    };
  }, [id, identityId]);

  const base = savedDraft(saved, usualCurrency);
  const draft = toForm(base, edit);

  /** The form as it is now, for answers that arrive later than the press that asked. */
  const now = useRef({ base, draft, edit });
  useLayoutEffect(() => {
    now.current = { base, draft, edit };
  });

  const change = (values: Partial<Draft>) => setEdit((prev) => withValues(prev, now.current.base, values));

  const setFound = (field: keyof Draft, found?: Found) =>
    setEdit((prev) => ({ ...prev, found: { ...prev.found, [field]: found } }));

  const take = (field: keyof Draft, found: Found) =>
    setEdit((prev) => ({
      ...withValues(prev, now.current.base, found.values, found),
      found: { ...prev.found, [field]: undefined },
    }));

  /** Puts a found value into an empty field, or beside a filled one. Returns a message to show. */
  const receive = (field: keyof Draft, label: string, found: Found): string => {
    const { draft, edit } = now.current;
    if (isSame(draft, found.values)) {
      setFound(field);
      return `${found.says} That is what you have already.`;
    }
    const isEmpty = (draft[field] ?? "") === "";
    const choseCurrency = field === "price" && Boolean(edit.money.picked);
    if (isEmpty && !choseCurrency) {
      take(field, found);
      return `${label} filled in. Press Save to keep it.`;
    }
    setFound(field, found);
    return isEmpty
      ? "You chose a currency, so Steam's price stands below the empty price field. Press “Use it” to take it with its own currency."
      : `${label} was already filled in, so it stays. Press “Use it” below it to take what was found.`;
  };

  /**
   * Forgets what Steam said and is not saved yet, taken or not: everything, or the playtime and its status.
   * What stood in a field before "Use it" comes back. Returns what it was, such as "price, playtime".
   */
  const dropSteam = (what: "everything" | "playtime"): string => {
    const { draft, edit } = now.current;
    const { steam, found, money, beforeSteamStatus } = edit;
    const everything = what === "everything";
    const suggested = steam != null && nextStatus(draft.status, draft.hours, steam) !== draft.status;
    const priceOffered = found.price != null && !isSame(draft, found.price.values);
    setEdit((prev) => {
      const next = { ...prev, steam: null };
      if (everything) {
        next.found = { ...prev.found, price: undefined };
        next.money = prev.money.beforeSteam ?? prev.money;
      }
      if (prev.beforeSteamStatus) {
        next.changes = { ...prev.changes };
        delete next.changes.status;
        Object.assign(next.changes, prev.beforeSteamStatus);
        next.beforeSteamStatus = null;
      }
      return next;
    });
    // Only what leaves the form is named.
    const names = [
      everything && (priceOffered || money.beforeSteam) && "price",
      steam && "playtime",
      (suggested || beforeSteamStatus) && "status",
    ].filter((name): name is string => Boolean(name));
    return names.join(", ");
  };

  /** Changes the Steam app ID. Returns what was found with the old number and is dropped with it. */
  const changeAppId = (appid: string): string => {
    const dropped = parseAppId(appid) === parseAppId(now.current.draft.appid) ? "" : dropSteam("everything");
    change({ appid });
    return dropped;
  };

  const offer = (field: keyof Draft): Found | undefined => {
    const found = edit.found[field];
    return found && !isSame(draft, found.values) ? found : undefined;
  };

  const suggested = edit.steam && nextStatus(draft.status, draft.hours, edit.steam);
  const statusOffer: Found | undefined =
    suggested && suggested !== draft.status
      ? { values: { status: suggested }, says: `Steam suggests ${suggested}.` }
      : undefined;

  return {
    draft,
    change,
    receive,
    take,
    offer,
    statusOffer,
    /** For a look-up that found nothing: an older find for the field is no longer true. */
    forget: (field: keyof Draft) => setFound(field),
    changeAppId,
    dropPlaytime: () => dropSteam("playtime"),
    setSteam: (steam: SteamPlaytime) => setEdit((prev) => ({ ...prev, steam })),
    /** The Steam app ID in the field right now. */
    currentAppId: () => parseAppId(now.current.draft.appid),
    appIdChanged: "appid" in edit.changes,
    save: () => saveEdit(row, base, draft, edit),
  };
}

/** Writes what was changed, and nothing else, to the entry and the game. False if the entry is no longer there. */
async function saveEdit(
  row: Row,
  base: Draft,
  draft: Draft,
  { changes, money, hoursSource, steam }: Edit,
): Promise<boolean> {
  const tables = [db.library, db.identities, db.settings, db.steamOwned, db.steamRecent, db.steamAchievements];
  const isSaved = await db.transaction("rw", tables, async () => {
    // Read here, because a background look-up may have saved something while the window was open.
    const entry = await db.library.get(row.id);
    if (!entry) return false;
    const game = await db.identities.get(row.identityId);
    const item: Partial<LibraryItem> = steam ? await saveSteamPlaytime(entry, steam) : {};
    const identity: Partial<Identity> = {};

    if ("status" in changes) item.status = draft.status;
    // Without a price the currency says nothing.
    const isSamePair = draft.price === base.price && (draft.price == null || draft.currency === base.currency);
    if (!isSamePair && "price" in money) {
      item.price = draft.price ?? undefined;
      item.currencyCode = (draft.price != null && draft.currency) || undefined;
    } else if (!isSamePair && entry.price != null) {
      // Only the currency was picked here, so it goes with the price that is saved now.
      item.currencyCode = draft.currency || undefined;
    }
    if ("hours" in changes) {
      item.ttbMedianMainH = identity.ttbMedianMainH = draft.hours ?? undefined;
      identity.ttbSource = draft.hours == null ? undefined : hoursSource;
    }
    if ("openCritic" in changes) {
      item.ocScore = draft.openCritic ?? undefined;
      identity.ocScore = draft.openCritic;
    }
    if ("metacritic" in changes) {
      item.mcScore = draft.metacritic ?? undefined;
      identity.mcScore = draft.metacritic;
    }
    if ("openCritic" in changes || "metacritic" in changes) {
      const { openCritic, metacritic } = { ...criticScores({ ...entry, identity: game }), ...changes };
      const isRawg = game?.criticScoreSource === "rawg" && !("openCritic" in changes);
      // Metacritic is shown first when the game has both.
      identity.criticScoreSource =
        metacritic != null ? "metacritic" : openCritic == null ? undefined : isRawg ? "rawg" : "opencritic";
    }
    if ("appid" in changes) identity.appid = parseAppId(draft.appid) ?? undefined;
    if ("cover" in changes) identity.igdbCoverId = draft.cover;

    if (Object.keys(item).length) await db.library.update(row.id, item);
    if (game && Object.keys(identity).length) await db.identities.update(game.id, identity);
    return true;
  });
  if (isSaved && steam) resetSteamUser(steam.steamid);
  return isSaved;
}

/** The look-ups that ask with the person's own key. */
const WITH_KEY = ["OpenCritic score", "Steam playtime"];

/** Says in plain words why a look-up got no answer. The error's own text is for the console. */
export function describeFailure(lookup: string, error: unknown): string {
  const [source] = lookup.split(" ");
  if (error instanceof Error && isMissingKeyError(error)) return error.message;
  const text = error instanceof Error ? error.message : String(error);
  if (source === "Steam" && /player not found|no match|vanity/i.test(text)) {
    return "Steam could not find your profile. Check your Steam ID in Settings.";
  }
  if (isSourceRefused(error) || /HTTP\D*\b40[13]\b/.test(text)) {
    return `${source} refused the request.${WITH_KEY.includes(lookup) ? " Check your key in Settings." : ""}`;
  }
  return `${source} could not be reached. Try again later.`;
}

const ENABLED = "input:enabled, select:enabled, button:enabled";

/** A found value and the button that takes it. */
export function Offer({ says, onUse }: { says: string; onUse: () => void }) {
  const id = useId();
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm">
      <span id={id}>{says}</span>
      <button
        type="button"
        className="btn-ghost !px-2 !py-1 underline"
        aria-describedby={id}
        onClick={(event) => {
          // The button goes away, so the focus moves to the field it filled, or else to the next control.
          const button = event.currentTarget;
          const near = button.closest("div, fieldset")?.querySelectorAll<HTMLElement>(ENABLED) ?? [];
          const all = [...(button.form?.querySelectorAll<HTMLElement>(ENABLED) ?? [])];
          [...near, ...all.slice(all.indexOf(button) + 1)].find((control) => control !== button)?.focus();
          onUse();
        }}
      >
        Use it
      </button>
    </p>
  );
}

/** Puts each offer under the field with that label. */
export function WithOffers({
  offers,
  onUse,
  children,
}: {
  offers: Record<string, [keyof Draft, Found | undefined]>;
  onUse: (field: keyof Draft, found: Found, label: string) => void;
  children: ReactNode;
}) {
  return Children.map(children, (child) => {
    const label = isValidElement<{ label: string }>(child) ? child.props.label : "";
    const [field, found] = offers[label] ?? [];
    return (
      <div className="min-w-0 space-y-1">
        {child}
        {field && found ? <Offer says={found.says} onUse={() => onUse(field, found, label)} /> : null}
      </div>
    );
  });
}
