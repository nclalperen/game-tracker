import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { flags, normalizeTitle, type Identity, type LibraryItem, type Status } from "@tracker/core";
import Modal from "@/components/Modal";
import { DataInspector } from "@/components/DataInspector";
import { getMCEntry, loadMCIndex, mcKey } from "@/data/metacriticIndex";
import { db, getPriceCurrency } from "@/db";
import { fetchOpenCriticScore, isTauri } from "@/desktop/bridge";
import { useHLTB } from "@/hooks/useHLTB";
import { useIGDB } from "@/hooks/useIGDB";
import { currencyOptions } from "@/utils/currency";
import { invalidateGameDetails } from "./detailsModule";
import { criticScores, hoursToBeat, notifyLibraryChanged, STATUSES, type Row } from "./rows";
import { findSteamPrice, syncSteamPlaytime } from "./steamSync";

type Draft = {
  status: Status;
  price: number | null;
  currency: string;
  hours: number | null;
  openCritic: number | null;
  metacritic: number | null;
};

function toDraft(row: Row): Draft {
  return {
    status: row.status,
    price: row.price ?? null,
    currency: row.currencyCode ?? "",
    hours: hoursToBeat(row),
    ...criticScores(row),
  };
}

function parseAppId(input: string): number | null {
  const match = input.trim().match(/^(\d+)$|store\.steampowered\.com\/app\/(\d+)/i);
  return match ? Number(match[1] ?? match[2]) : null;
}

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

type EditorProps = {
  row: Row;
  onClose: () => void;
  onNotify: (message: string) => void;
};

/** Edits one library entry. Mount it with a `key` so a different entry starts from its own values. */
export default function GameEditor({ row, onClose, onNotify }: EditorProps) {
  const { identity } = row;
  const title = identity?.title?.trim() ?? "";
  const appid = identity?.appid ?? null;
  const [draft, setDraft] = useState<Draft>(() => toDraft(row));
  const [appidInput, setAppidInput] = useState(appid ? String(appid) : "");
  const [busy, setBusy] = useState<string | null>(null);
  /** Shown inside the dialog, because the page behind it is hidden from assistive technology. */
  const [message, setMessage] = useState("");
  const { enabled: igdbOn, fetchMeta } = useIGDB();
  const { enabled: hltbOn, fetchTTB } = useHLTB();
  const patch = (changes: Partial<Draft>) => setDraft((prev) => ({ ...prev, ...changes }));

  useEffect(() => setAppidInput(appid ? String(appid) : ""), [appid]);

  // Only a new price takes the usual currency. A saved price without one stays that way until the person says.
  const hadPrice = row.price != null;
  useEffect(() => {
    if (hadPrice) return;
    let cancelled = false;
    void getPriceCurrency().then((code) => {
      if (!cancelled && code) setDraft((prev) => (prev.currency ? prev : { ...prev, currency: code }));
    });
    return () => {
      cancelled = true;
    };
  }, [hadPrice]);

  const store = async (item: Partial<LibraryItem>, game: Partial<Identity> = {}) => {
    if (Object.keys(item).length) await db.library.update(row.id, item);
    if (identity?.id && Object.keys(game).length) await db.identities.update(identity.id, game);
    invalidateGameDetails(row.identityId);
    notifyLibraryChanged();
  };

  /** Runs one lookup at a time and always ends with a message, also when it fails. */
  const run = (name: string, task: () => Promise<string>) => async () => {
    setBusy(name);
    setMessage("");
    try {
      setMessage(await task());
    } catch (error) {
      console.error(`${name} failed`, error);
      setMessage(error instanceof Error && error.message ? error.message : `${name} did not answer.`);
    } finally {
      setBusy(null);
    }
  };

  const lookUpOpenCritic = async () => {
    const found = await fetchOpenCriticScore(title);
    if (found == null) return "OpenCritic has no score for this game.";
    const score = Math.round(found);
    patch({ openCritic: score, metacritic: null });
    await store({ ocScore: score, mcScore: undefined }, { ocScore: score, mcScore: null, criticScoreSource: "opencritic" });
    return `OpenCritic score set to ${score}.`;
  };

  const lookUpMetacritic = async () => {
    await loadMCIndex();
    const entry = await getMCEntry(mcKey(title, identity?.platform, undefined));
    if (!entry?.score) return "Metacritic has no score for this game.";
    const score = Math.round(entry.score);
    patch({ metacritic: score, openCritic: null });
    await store({ mcScore: score, ocScore: undefined }, { mcScore: score, ocScore: null, criticScoreSource: "metacritic" });
    return `Metacritic score set to ${score}.`;
  };

  const lookUpHours = async () => {
    const { mainMedianHours: hours, source } = await fetchTTB(title, identity?.platform);
    if (hours == null) return "HowLongToBeat has no time for this game.";
    patch({ hours });
    await store({ ttbMedianMainH: hours }, { ttbMedianMainH: hours, ...(source === "off" ? {} : { ttbSource: source }) });
    return `Hours to beat set to ${hours}.`;
  };

  const lookUpIgdb = async () => {
    const meta = await fetchMeta(title);
    if (!meta) return "IGDB does not know this game.";
    await store({}, meta as Partial<Identity>);
    return "IGDB data saved.";
  };

  const lookUpPrice = async () => {
    const found = appid ? await findSteamPrice(appid) : null;
    if (!found) return "Steam has no price for this game.";
    patch({ price: found.price, currency: found.currency });
    await store({ price: found.price, currencyCode: found.currency });
    return "Steam price saved.";
  };

  const syncSteam = async () => {
    if (!appid) return "Add the Steam app ID first.";
    const { message, status } = await syncSteamPlaytime(row, appid);
    if (status) patch({ status });
    await store({});
    return message;
  };

  const saveAppId = async () => {
    const parsed = parseAppId(appidInput);
    if (!parsed) return "Enter a Steam app ID or the address of a Steam store page.";
    if (!identity) return "This entry is not linked to a game.";
    await store({}, { appid: parsed });
    return `Steam app ID ${parsed} saved.`;
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const { status, price, currency, hours, openCritic, metacritic } = draft;
    // A game keeps one critic score. Metacritic wins when both fields are filled in.
    const keptOpenCritic = metacritic != null ? null : openCritic;
    const criticScoreSource =
      metacritic != null
        ? "metacritic"
        : keptOpenCritic == null
          ? undefined
          : identity?.criticScoreSource === "rawg"
            ? "rawg"
            : "opencritic";
    await store(
      {
        status,
        price: price ?? undefined,
        currencyCode: (price != null && currency) || undefined,
        ttbMedianMainH: hours ?? undefined,
        ocScore: keptOpenCritic ?? undefined,
        mcScore: metacritic ?? undefined,
      },
      {
        ttbMedianMainH: hours ?? undefined,
        ttbSource: hours == null ? undefined : hours === hoursToBeat(row) ? identity?.ttbSource : "manual",
        ocScore: keptOpenCritic,
        mcScore: metacritic,
        criticScoreSource,
      },
    );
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
    { name: "Steam price", task: lookUpPrice, off: !isTauri ? "desktop app only" : !appid && "needs a Steam app ID" },
    { name: "Steam playtime", task: syncSteam, off: !isTauri ? "desktop app only" : !appid && "needs a Steam app ID" },
  ];
  const context = [identity?.platform, row.account?.label, row.member?.name, ...(row.services ?? [])].filter(Boolean);

  return (
    <Modal open title={`Edit ${title || "untitled game"}`} onClose={onClose}>
      <form className="space-y-5" onSubmit={save}>
        {context.length ? <p className="text-sm">{[...new Set(context)].join(" · ")}</p> : null}

        <div className="grid gap-3 sm:grid-cols-2">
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
        </fieldset>

        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-56">
            <Labelled label="Steam app ID or store address">
              <input className="input" value={appidInput} onChange={(event) => setAppidInput(event.target.value)} />
            </Labelled>
          </div>
          <button
            type="button"
            className="btn-ghost"
            disabled={busy != null || !appidInput.trim() || appidInput.trim() === String(appid ?? "")}
            onClick={run("Steam app ID", saveAppId)}
          >
            Save app ID
          </button>
        </div>

        <p role="status" className="min-h-6 text-sm">
          {message}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className="btn">
            Save
          </button>
          <button type="button" className="btn-ghost" onClick={onClose}>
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
