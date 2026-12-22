import { Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Identity, LibraryItem, Status } from "@tracker/core";
import { db, getPriceCurrency } from "@/db";
import { isMissingKeyError } from "@/state/apiKeys";
import { isSourceRefused } from "@/utils/sourceErrors";
import { resetSteamUser } from "./detailsModule";
import { criticScores, hoursToBeat, type Row } from "./rows";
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
export type Found = { values: Partial<Draft>; says: string; hoursSource?: HoursSource; fromSteam?: boolean };

type Edit = {
  /** Only what was changed in this window. Every other field shows the saved game. */
  changes: Partial<Draft>;
  /** Where changed hours come from. */
  hoursSource: HoursSource;
  /** Found values that stand beside a filled field. */
  found: Partial<Record<keyof Draft, Found>>;
  /** Playtime from Steam, waiting for Save. */
  steam: SteamPlaytime | null;
  /** Fields that hold what Steam said about the app ID, each with the change that stood there before. */
  fromSteam: Partial<Record<keyof Draft, Partial<Draft>>>;
};

const NO_EDIT: Edit = { changes: {}, hoursSource: "manual", found: {}, steam: null, fromSteam: {} };

function savedDraft(row: Row, usualCurrency: string): Draft {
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

const keysOf = (values: Partial<Record<keyof Draft, unknown>>) => Object.keys(values) as Array<keyof Draft>;
const isSame = (draft: Draft, values: Partial<Draft>) => keysOf(values).every((key) => draft[key] === values[key]);

/** Puts values into the form. One that equals the saved one is no change. */
function withValues(prev: Edit, base: Draft, values: Partial<Draft>, hoursSource: HoursSource): Edit {
  const changes = { ...prev.changes, ...values };
  const fromSteam = { ...prev.fromSteam };
  for (const key of keysOf(values)) {
    if (changes[key] === base[key]) delete changes[key];
    delete fromSteam[key];
  }
  return { ...prev, changes, fromSteam, hoursSource: "hours" in values ? hoursSource : prev.hoursSource };
}

export function parseAppId(input: string): number | null {
  const match = input.trim().match(/^(\d+)$|store\.steampowered\.com\/app\/(\d+)/i);
  return match ? Number(match[1] ?? match[2]) : null;
}

/** The state of the edit window. Nothing reaches the database before `save`. */
export function useEditing(row: Row) {
  const [saved, setSaved] = useState(row);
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
  const draft: Draft = { ...base, ...edit.changes };

  /** The form as it is now, for answers that arrive later than the press that asked. */
  const now = useRef({ base, draft, edit });
  useLayoutEffect(() => {
    now.current = { base, draft, edit };
  });

  const change = (values: Partial<Draft>) => setEdit((prev) => withValues(prev, now.current.base, values, "manual"));

  const setFound = (field: keyof Draft, found?: Found) =>
    setEdit((prev) => ({ ...prev, found: { ...prev.found, [field]: found } }));

  const take = (field: keyof Draft, found: Found) =>
    setEdit((prev) => {
      const next = withValues(prev, now.current.base, found.values, found.hoursSource);
      next.found = { ...prev.found, [field]: undefined };
      if (found.fromSteam) {
        for (const key of keysOf(found.values)) {
          const before = key in prev.changes ? { [key]: prev.changes[key] } : {};
          next.fromSteam[key] = prev.fromSteam[key] ?? before;
        }
      }
      return next;
    });

  /** Puts a found value into an empty field, or beside a filled one. Returns a message to show. */
  const receive = (field: keyof Draft, label: string, found: Found): string => {
    const { draft, edit } = now.current;
    if (isSame(draft, found.values)) {
      setFound(field);
      return `${found.says} That is what you have already.`;
    }
    const isEmpty = (draft[field] ?? "") === "";
    const choseCurrency = field === "price" && Boolean(edit.changes.currency);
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
    const { steam, found, fromSteam } = edit;
    const everything = what === "everything";
    const suggested = steam != null && nextStatus(draft.status, draft.hours, steam) !== draft.status;
    setEdit((prev) => {
      const next = { ...prev, changes: { ...prev.changes }, fromSteam: { ...prev.fromSteam }, steam: null };
      if (everything) next.found = { ...prev.found, price: undefined };
      for (const key of keysOf(everything ? prev.fromSteam : { status: undefined })) {
        if (!prev.fromSteam[key]) continue;
        delete next.changes[key];
        Object.assign(next.changes, prev.fromSteam[key]);
        delete next.fromSteam[key];
      }
      return next;
    });
    const names = [
      everything && (found.price || fromSteam.price) && "price",
      steam && "playtime",
      (suggested || fromSteam.status) && "status",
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
      ? { values: { status: suggested }, says: `Steam suggests ${suggested}.`, fromSteam: true }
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
    save: () => saveEdit(row, saved, draft, edit),
  };
}

/** Writes what was changed, and nothing else, to the entry and the game. False if the entry is no longer there. */
async function saveEdit(
  row: Row,
  saved: Row,
  draft: Draft,
  { changes, hoursSource, steam, fromSteam }: Edit,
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
    const newPrice = draft.price == null || saved.price == null || entry.price == null;
    if ((fromSteam.price && fromSteam.currency) || ("price" in changes && newPrice)) {
      // Steam's price, a first price and an emptied one bring their currency.
      item.price = draft.price ?? undefined;
      item.currencyCode = (draft.price != null && draft.currency) || undefined;
    } else {
      // The other one stays as it is saved now, which another tab may have changed.
      if ("price" in changes) item.price = draft.price ?? undefined;
      // A currency without a price says nothing, and one chosen before there was a price is not about that price.
      if ("currency" in changes && !newPrice) item.currencyCode = draft.currency || undefined;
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
