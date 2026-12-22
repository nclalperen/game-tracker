import { useState } from "react";
import { checkRawgKey, clearRawgApiCache } from "@/apis/rawg";
import { isTauri } from "@/desktop/bridge";
import { KEY_PROVIDERS, KeyForm } from "@/components/KeyPrompt";
import { canStoreKey, getRawgKey, removeKey, useKeyStatuses, type KeyName, type KeyStatus } from "@/state/apiKeys";
import { SettingsCard, StatusLine, useTask } from "./ui";

const NAMES: KeyName[] = ["rawg", "steam", "opencritic"];

function describeStatus(status: KeyStatus): string {
  if (!status.set) return "Not added";
  if (status.source === "env") return "Set by this computer's environment";
  if (status.source === "build") return "Included in this copy of the app";
  return status.hint ? `Added, ends in ${status.hint}` : "Added";
}

function KeyRow({ name, status }: { name: KeyName; status: KeyStatus }) {
  const { label, use, url, site } = KEY_PROVIDERS[name];
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const task = useTask();
  const available = canStoreKey(name);
  const removable = status.source === "store";

  const test = () =>
    task.run("Checking the key...", async () => {
      const key = await getRawgKey();
      const result = key ? await checkRawgKey(key) : "rejected";
      if (result === "rejected") throw new Error("RAWG didn't accept this key. Replace it with a new one.");
      if (result === "unknown") throw new Error("RAWG could not be reached. Try again in a moment.");
      return "RAWG accepted the key.";
    });

  const remove = () =>
    task.run("Removing the key...", async () => {
      await removeKey(name);
      if (name === "rawg") clearRawgApiCache();
      return `The ${label} key was removed.`;
    });

  return (
    <li className="space-y-3 border-t border-zinc-200 py-4" aria-label={`${label} key`}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <h3 className="font-semibold">{label}</h3>
          <p className="text-sm text-zinc-600">{use}</p>
        </div>
        <p className={`text-sm font-medium ${status.set ? "text-emerald-700 [[data-theme=dark]_&]:text-emerald-400" : "text-zinc-600"}`}>
          {available ? describeStatus(status) : "Desktop app only"}
        </p>
        {available ? (
          <div className="flex flex-wrap gap-2">
            {name === "rawg" && status.set ? (
              <button type="button" className="btn-ghost" disabled={task.busy} onClick={test}>
                Test
              </button>
            ) : null}
            <button
              type="button"
              className="btn-ghost"
              aria-expanded={editing}
              onClick={() => {
                setSaved(null);
                setEditing((open) => !open);
              }}
            >
              {editing ? "Cancel" : status.set ? "Replace" : "Add key"}
            </button>
            {removable ? (
              <button type="button" className="btn-ghost" disabled={task.busy} onClick={remove}>
                Remove
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {editing ? (
        <div className="space-y-2">
          <p className="text-sm">
            <a className="text-emerald-700 underline [[data-theme=dark]_&]:text-emerald-400" href={url} target="_blank" rel="noreferrer">
              Get a key at {site}
            </a>
          </p>
          <KeyForm
            provider={name}
            onSaved={(message) => {
              setSaved(message);
              setEditing(false);
            }}
          />
        </div>
      ) : null}
      <StatusLine status={task.status ?? (saved ? { tone: "ok", text: saved } : null)} />
    </li>
  );
}

export default function KeysCard() {
  const { statuses, error } = useKeyStatuses();
  return (
    <SettingsCard
      title="Keys"
      description={
        isTauri
          ? "Kept in your computer's credential store. Never added to backups or diagnostics files."
          : "This browser stores a saved key as plain text. Keys are never added to backups."
      }
    >
      {error ? <StatusLine status={{ tone: "error", text: error }} /> : null}
      {statuses ? (
        <ul>
          {NAMES.map((name) => (
            <KeyRow key={name} name={name} status={statuses[name]} />
          ))}
        </ul>
      ) : null}
    </SettingsCard>
  );
}
