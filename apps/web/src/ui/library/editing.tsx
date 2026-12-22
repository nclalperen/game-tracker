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
export type Found = { values: Partial<Draft>; says: string; hoursSource?: HoursSource };

type Edit = {
  /** Only what was changed in this window. Every other field shows the saved game. */
  changes: Partial<Draft>;
  /** Where changed hours come from. */
  hoursSource: HoursSource;
  /** Found values that stand beside a filled field. */
  found: Partial<Record<keyof Draft, Found>>;
  /** Playtime from Steam, waiting for Save. */
  steam: SteamPlaytime | null;
};

const NO_EDIT: Edit = { changes: {}, hoursSource: "manual", found: {}, steam: null };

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

const keysOf = (values: Partial<Draft>) => Object.keys(values) as Array<keyof Draft>;
const isSame = (draft: Draft, values: Partial<Draft>) => keysOf(values).every((key) => draft[key] === values[key]);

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

  const change = (values: Partial<Draft>, hoursSource: HoursSource = "manual") =>
    setEdit((prev) => {
      const changes = { ...prev.changes, ...values };
      // A value put back to the saved one is no change.
      for (const key of keysOf(values)) if (changes[key] === now.current.base[key]) delete changes[key];
      const next = { ...prev, changes };
      if ("hours" in values) next.hoursSource = hoursSource;
      if ("appid" in values) {
        // These belong to the old number.
        next.steam = null;
        next.found = { ...prev.found, price: undefined };
      }
      return next;
    });

  const setFound = (field: keyof Draft, found?: Found) =>
    setEdit((prev) => ({ ...prev, found: { ...prev.found, [field]: found } }));

  const take = (field: keyof Draft, found: Found) => {
    setFound(field);
    change(found.values, found.hoursSource);
  };

  /** Puts a found value into an empty field, or beside a filled one. Returns a message to show. */
  const receive = (field: keyof Draft, label: string, found: Found): string => {
    const { draft, edit } = now.current;
    if (isSame(draft, found.values)) {
      setFound(field);
      return `${found.says} That is what you have already.`;
    }
    const isEmpty = (draft[field] ?? "") === "" && !(field === "price" && edit.changes.currency);
    if (isEmpty) {
      take(field, found);
      return `${label} filled in. Press Save to keep it.`;
    }
    setFound(field, found);
    return `${label} was already filled in, so it stays. Press “Use it” below it to take what was found.`;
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
    steam: edit.steam,
    setSteam: (steam: SteamPlaytime | null) => setEdit((prev) => ({ ...prev, steam })),
    /** The Steam app ID in the field right now. */
    currentAppId: () => parseAppId(now.current.draft.appid),
    appIdChanged: "appid" in edit.changes,
    save: () => saveEdit(row, saved, draft, edit),
  };
}

/** Writes what was changed, and nothing else, to the entry and the game. */
async function saveEdit(row: Row, saved: Row, draft: Draft, { changes, hoursSource, steam }: Edit) {
  const tables = [db.library, db.identities, db.settings, db.steamOwned, db.steamRecent, db.steamAchievements];
  await db.transaction("rw", tables, async () => {
    // Read here, because a background look-up may have saved something while the window was open.
    const entry = await db.library.get(row.id);
    if (!entry) throw new Error("The entry is gone");
    const game = await db.identities.get(row.identityId);
    const item: Partial<LibraryItem> = steam ? await saveSteamPlaytime(entry, steam) : {};
    const identity: Partial<Identity> = {};

    if ("status" in changes) item.status = draft.status;
    // An amount and its currency go together. A currency alone, without any price, says nothing.
    if (("price" in changes || "currency" in changes) && (draft.price != null || saved.price != null)) {
      item.price = draft.price ?? undefined;
      item.currencyCode = (draft.price != null && draft.currency) || undefined;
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
  });
  if (steam) resetSteamUser(steam.steamid);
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
          // The button goes away, so the focus moves to the field it filled.
          event.currentTarget.closest("div, fieldset")?.querySelector<HTMLElement>("input, select, button")?.focus();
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
