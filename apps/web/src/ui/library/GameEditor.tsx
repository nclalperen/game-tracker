import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { flags, formatMinutes, normalizeTitle, type Status } from "@tracker/core";
import Modal from "@/components/Modal";
import { DataInspector } from "@/components/DataInspector";
import { getMCEntry, loadMCIndex, mcKey } from "@/data/metacriticIndex";
import { db } from "@/db";
import { fetchOpenCriticScore, isTauri } from "@/desktop/bridge";
import { useHLTB } from "@/hooks/useHLTB";
import { useIGDB } from "@/hooks/useIGDB";
import { currencyOptions, formatMoney } from "@/utils/currency";
import { invalidateGameDetails } from "./detailsModule";
import { describeFailure, Offer, parseAppId, useEditing, WithOffers, type Draft, type Found } from "./editing";
import { notifyLibraryChanged, STATUSES, type Row } from "./rows";
import { findSteamPlaytime, findSteamPrice } from "./steamSync";

function NumberField({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: number | null;
  max?: number;
  onChange: (value: number | null) => void;
}) {
  return (
    <Labelled label={label}>
      <input
        className="input"
        type="number"
        min={0}
        max={max}
        step="any"
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value === "" ? null : event.target.valueAsNumber)}
      />
    </Labelled>
  );
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
      {label}
      {children}
    </label>
  );
}

const NO_APP_ID = "Enter a Steam app ID or the address of a Steam store page.";

type EditorProps = {
  row: Row;
  onClose: () => void;
  onNotify: (message: string) => void;
};

/** Edits one library entry. Mount it with a `key` so a different entry starts from its own values. */
export default function GameEditor({ row, onClose, onNotify }: EditorProps) {
  const { identity } = row;
  const title = identity?.title?.trim() ?? "";
  const editing = useEditing(row);
  const { draft, change: patch, receive, forget, offer } = editing;
  const appidInput = draft.appid;
  const [busy, setBusy] = useState<string | null>(null);
  /** Shown inside the dialog, because the page behind it is hidden from assistive technology. */
  const [message, setMessage] = useState("");
  const { enabled: igdbOn, fetchMeta } = useIGDB();
  const { enabled: hltbOn, fetchTTB } = useHLTB();

  /** What was dropped while a look-up was running. Its answer must not push this out of sight. */
  const droppedNote = useRef("");
  const setAppidInput = (appid: string) => {
    const dropped = editing.changeAppId(appid);
    if (!dropped) return;
    droppedNote.current = `You changed the Steam app ID, so nothing found with the old one is kept. Dropped: ${dropped}.`;
    setMessage(droppedNote.current);
  };

  /** Runs one lookup at a time and always ends with a message, also when it fails. */
  const run = (name: string, task: () => Promise<string>) => async () => {
    setBusy(name);
    setMessage("");
    droppedNote.current = "";
    const answer = (text: string) => setMessage([droppedNote.current, text].filter(Boolean).join(" "));
    try {
      answer(await task());
    } catch (error) {
      console.error(`${name} failed`, error);
      answer(describeFailure(name, error));
    } finally {
      setBusy(null);
    }
  };

  /** An older find for the field goes too, because it is no longer what the source says. */
  const foundNothing = (field: keyof Draft, message: string) => {
    forget(field);
    return message;
  };

  // The look-ups only fill the form. Nothing is saved before Save.
  const lookUpOpenCritic = async () => {
    const found = await fetchOpenCriticScore(title);
    if (found == null) return foundNothing("openCritic", "OpenCritic has no score for this game.");
    const openCritic = Math.round(found);
    return receive("openCritic", "OpenCritic score", { values: { openCritic }, says: `OpenCritic says ${openCritic}.` });
  };

  const lookUpMetacritic = async () => {
    await loadMCIndex();
    const entry = await getMCEntry(mcKey(title, identity?.platform, undefined));
    if (!entry?.score) return foundNothing("metacritic", "Metacritic has no score for this game.");
    const metacritic = Math.round(entry.score);
    return receive("metacritic", "Metacritic score", { values: { metacritic }, says: `Metacritic says ${metacritic}.` });
  };

  const lookUpHours = async () => {
    const { mainMedianHours: hours, source } = await fetchTTB(title, identity?.platform);
    if (hours == null || source === "off") return foundNothing("hours", "HowLongToBeat has no time for this game.");
    return receive("hours", "Hours to beat", { values: { hours }, says: `HowLongToBeat says ${hours}.`, hoursSource: source });
  };

  const lookUpIgdb = async () => {
    const cover = (await fetchMeta(title)).igdbCoverId;
    if (!cover) return foundNothing("cover", "IGDB does not know this game.");
    return receive("cover", "Cover", { values: { cover }, says: "IGDB found a cover." });
  };

  /** Asks Steam about the number in the field, and drops the answer if the number changed meanwhile. */
  const askSteam = async <T,>(ask: (appid: number) => Promise<T>, read: (answer: T) => string) => {
    const appid = parseAppId(draft.appid);
    if (!appid) return NO_APP_ID;
    const answer = await ask(appid);
    if (editing.currentAppId() !== appid) return "The Steam app ID changed before Steam answered. Look it up again.";
    return read(answer);
  };

  const lookUpPrice = () =>
    askSteam(findSteamPrice, (found) => {
      if (!found) return foundNothing("price", "Steam has no price for this game.");
      const { price, currency } = found;
      const says = `Steam says ${formatMoney(price, currency)}.`;
      return receive("price", "Price you paid", { values: { price, currency }, says });
    });

  const lookUpPlaytime = () => {
    /** Without a new answer the one from before goes, and the message says so. */
    const failed = (reason: string) => {
      const dropped = editing.dropPlaytime();
      return dropped ? `${reason} What Steam said before is no longer kept: ${dropped}.` : reason;
    };
    return askSteam(findSteamPlaytime, (found) => {
      if ("problem" in found) return failed(found.problem);
      editing.setSteam(found);
      return `Steam says you played ${formatMinutes(found.owned.playtimeForeverMin)}. Press Save to keep it.`;
    }).catch((error) => {
      console.error("Steam playtime failed", error);
      return failed(describeFailure("Steam playtime", error));
    });
  };

  const takeFound = (field: keyof Draft, found: Found, label: string) => {
    editing.take(field, found);
    setMessage(`${label} filled in. Press Save to keep it.`);
  };

  /** Closes without saving. A game that was deleted elsewhere meanwhile leaves the list too. */
  const leave = () => {
    onClose();
    void db.library.get(row.id).then((entry) => {
      if (!entry) notifyLibraryChanged();
    });
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (editing.appIdChanged && draft.appid.trim() && !parseAppId(draft.appid)) return setMessage(NO_APP_ID);
    if (editing.appIdChanged && !identity) return setMessage("This entry is not linked to a game.");
    try {
      if (!(await editing.save())) {
        onNotify(`${title || "This game"} is no longer in your library, so nothing was saved.`);
        return leave();
      }
    } catch (error) {
      console.error("Save failed", error);
      return setMessage("The game could not be saved. Try again.");
    }
    invalidateGameDetails(row.identityId);
    notifyLibraryChanged();
    onNotify(`${title || "Game"} saved.`);
    onClose();
  };

  const remove = async () => {
    if (!confirm(`Delete "${title || "this game"}" from your library?`)) return;
    await db.transaction("rw", db.library, db.plans, async () => {
      await db.library.delete(row.id);
      // The plan belongs to the game, so it stays while another copy does.
      const copies = await db.library.where("identityId").equals(row.identityId).count();
      if (copies === 0) await db.plans.where("identityId").equals(row.identityId).delete();
    });
    invalidateGameDetails(row.identityId);
    notifyLibraryChanged();
    onNotify(`${title || "Game"} deleted.`);
    onClose();
  };

  const openCriticOn = flags.openCriticEnabled || localStorage.getItem("oc_enabled") === "1";
  const lookups: Array<{ name: string; task: () => Promise<string>; off?: string | false }> = [
    { name: "OpenCritic score", task: lookUpOpenCritic, off: !isTauri ? "desktop app only" : !openCriticOn && "off in Settings" },
    { name: "Metacritic score", task: lookUpMetacritic },
    { name: "HowLongToBeat hours", task: lookUpHours, off: !hltbOn && "off in Settings" },
    { name: "IGDB data", task: lookUpIgdb, off: !igdbOn && "off in Settings" },
    { name: "Steam price", task: lookUpPrice, off: !isTauri ? "desktop app only" : !draft.appid.trim() && "needs a Steam app ID" },
    { name: "Steam playtime", task: lookUpPlaytime, off: !isTauri ? "desktop app only" : !draft.appid.trim() && "needs a Steam app ID" },
  ];
  const coverOffer = offer("cover");
  const context = [identity?.platform, row.account?.label, row.member?.name, ...(row.services ?? [])].filter(Boolean);

  return (
    <Modal open title={`Edit ${title || "untitled game"}`} onClose={leave}>
      <form className="space-y-5" onSubmit={save}>
        {context.length ? <p className="text-sm">{[...new Set(context)].join(" · ")}</p> : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <WithOffers
            offers={{
              Status: ["status", editing.statusOffer],
              "Hours to beat": ["hours", offer("hours")],
              "Price you paid": ["price", offer("price")],
              "OpenCritic score": ["openCritic", offer("openCritic")],
              "Metacritic score": ["metacritic", offer("metacritic")],
            }}
            onUse={takeFound}
          >
          <Labelled label="Status">
            <select
              className="select"
              value={draft.status}
              onChange={(event) => patch({ status: event.target.value as Status })}
            >
              {STATUSES.map((status) => (
                <option key={status}>{status}</option>
              ))}
            </select>
          </Labelled>
          <NumberField label="Hours to beat" value={draft.hours} onChange={(hours) => patch({ hours })} />
          <NumberField label="Price you paid" value={draft.price} onChange={(price) => patch({ price })} />
          <Labelled label="Currency">
            <select
              className="select"
              value={draft.currency}
              onChange={(event) => patch({ currency: event.target.value })}
            >
              <option value="">Not set</option>
              {currencyOptions(draft.currency).map(({ code, label }) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </Labelled>
          <NumberField label="OpenCritic score" max={100} value={draft.openCritic} onChange={(openCritic) => patch({ openCritic })} />
          <NumberField label="Metacritic score" max={100} value={draft.metacritic} onChange={(metacritic) => patch({ metacritic })} />
          </WithOffers>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Look up online</legend>
          <div className="flex flex-wrap gap-2">
            {lookups.map(({ name, task, off }) => (
              <button
                key={name}
                type="button"
                className="btn-ghost border-[color:var(--color-border)] text-sm"
                disabled={Boolean(off) || busy != null || !title}
                onClick={run(name, task)}
              >
                {busy === name ? `Getting ${name}…` : name}
                {off ? ` (${off})` : ""}
              </button>
            ))}
          </div>
          {coverOffer ? <Offer says={coverOffer.says} onUse={() => takeFound("cover", coverOffer, "Cover")} /> : null}
        </fieldset>

        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-56">
            <Labelled label="Steam app ID or store address">
              <input className="input" value={appidInput} onChange={(event) => setAppidInput(event.target.value)} />
            </Labelled>
          </div>
        </div>

        <p role="status" className="min-h-6 text-sm">
          {message}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className="btn">
            Save
          </button>
          <button type="button" className="btn-ghost" onClick={leave}>
            Cancel
          </button>
          <button type="button" className="btn-ghost ml-auto !text-red-700 dark:!text-red-300" onClick={remove}>
            Delete game
          </button>
        </div>

        <DataInspector
          rawTitle={title}
          normalizedTitle={title ? normalizeTitle(title) : ""}
          identityTitle={identity?.title ?? null}
          mcKey={title ? mcKey(title, identity?.platform, undefined) : ""}
        />
      </form>
    </Modal>
  );
}
