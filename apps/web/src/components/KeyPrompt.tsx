import { useId, useState, type FormEvent } from "react";
import { checkRawgKey, clearRawgApiCache } from "@/apis/rawg";
import { isTauri } from "@/desktop/bridge";
import { resolveVanity } from "@/desktop/steamBridge";
import { canStoreKey, saveKey, type KeyName } from "@/state/apiKeys";
import { StatusLine, useTask } from "@/components/settings/ui";

export const KEY_PROVIDERS: Record<KeyName, { label: string; use: string; url: string; site: string }> = {
  rawg: {
    label: "RAWG",
    use: "Explore, covers and screenshots",
    url: "https://rawg.io/apidocs",
    site: "rawg.io",
  },
  steam: {
    label: "Steam",
    use: "Owned games, playtime and wishlist",
    url: "https://steamcommunity.com/dev/apikey",
    site: "steamcommunity.com",
  },
  opencritic: {
    label: "OpenCritic",
    use: "Critic scores, through RapidAPI",
    url: "https://rapidapi.com/search/opencritic",
    site: "rapidapi.com",
  },
};

type CheckResult = "accepted" | "rejected" | "unknown";

/** Check a Steam key by looking up a well-known profile name. Uses the saved key. */
async function checkSavedSteamKey(): Promise<CheckResult> {
  try {
    await resolveVanity("valve");
    return "accepted";
  } catch (error) {
    const text = String((error as { message?: string } | null)?.message ?? error);
    if (/\b(401|403)\b/.test(text)) return "rejected";
    return "unknown";
  }
}

/**
 * Test a key. RAWG's is checked before it is saved. The page can't read back the
 * others, so they are checked through the native side once stored.
 */
async function saveAndTest(name: KeyName, value: string, forgetOnClose: boolean): Promise<string> {
  const { label } = KEY_PROVIDERS[name];
  let result: CheckResult = "unknown";
  if (name === "rawg") {
    result = await checkRawgKey(value);
    if (result === "rejected") {
      throw new Error("RAWG didn't accept this key, so it was not saved. Check that you copied all of it.");
    }
  }
  await saveKey(name, value, { forgetOnClose });
  if (name === "rawg") clearRawgApiCache();
  if (name === "steam") {
    result = await checkSavedSteamKey();
    if (result === "rejected") {
      throw new Error("The key was saved, but Steam didn't accept it. Check that you copied all of it.");
    }
  }
  return result === "accepted"
    ? `${label} accepted the key. It is saved.`
    : `The key is saved, but it could not be checked with ${label} just now.`;
}

export function KeyForm({ provider, onSaved }: { provider: KeyName; onSaved?: (message: string) => void }) {
  const { label } = KEY_PROVIDERS[provider];
  const [value, setValue] = useState("");
  const [forgetOnClose, setForgetOnClose] = useState(false);
  const { status, busy, run } = useTask();
  const inputId = useId();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const key = value.trim();
    if (!key || busy) return;
    void run(`Checking the key with ${label}...`, async () => {
      const message = await saveAndTest(provider, key, forgetOnClose);
      setValue("");
      onSaved?.(message);
      return message;
    });
  };

  return (
    <form className="space-y-3" onSubmit={submit}>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          <label htmlFor={inputId} className="text-sm font-medium">
            {label} key
          </label>
          <input
            id={inputId}
            className="input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste your key"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </div>
        <button type="submit" className="btn disabled:opacity-50" disabled={busy || !value.trim()}>
          {busy ? "Checking..." : "Save and test"}
        </button>
      </div>
      {!isTauri ? (
        <>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={forgetOnClose}
              onChange={(event) => setForgetOnClose(event.target.checked)}
            />
            Forget the key when I close this tab
          </label>
          <p className="text-sm text-zinc-600">
            This browser stores the key as plain text. Anyone who can use this browser profile, and any extension with
            access to this page, could read it.
          </p>
        </>
      ) : null}
      <StatusLine status={status} />
    </form>
  );
}

/**
 * Asks for a missing key on the page that needs it. Show it when a call fails
 * with `isMissingKeyError(error)`, and reload the page's data in `onSaved`.
 * Set `refused` when there is a saved key but the service turned it away.
 */
export default function KeyPrompt({
  provider,
  title,
  description,
  refused = false,
  onSaved,
}: {
  provider: KeyName;
  title?: string;
  description?: string;
  refused?: boolean;
  onSaved?: () => void;
}) {
  const { label, use, url, site } = KEY_PROVIDERS[provider];
  return (
    <section className="card max-w-3xl space-y-4 !p-6" aria-label={refused ? `Replace the ${label} key` : `Add a ${label} key`}>
      <div className="space-y-1">
        <h2 className="text-xl font-semibold">{title ?? (refused ? `Replace your ${label} key` : `Add your ${label} key`)}</h2>
        {refused ? (
          <p role="alert" className="text-sm text-rose-700 [[data-theme=dark]_&]:text-rose-400">
            {label} didn't accept the saved key. Add a new one.
          </p>
        ) : null}
        <p className="text-sm text-zinc-600">{description ?? `Used for: ${use.toLowerCase()}.`}</p>
      </div>
      {canStoreKey(provider) ? (
        <>
          <p className="text-sm">
            <a className="font-semibold text-emerald-700 underline [[data-theme=dark]_&]:text-emerald-400" href={url} target="_blank" rel="noreferrer">
              Get a key at {site}
            </a>
          </p>
          <KeyForm provider={provider} onSaved={() => onSaved?.()} />
        </>
      ) : (
        <p className="text-sm">{label} works in the desktop app only.</p>
      )}
    </section>
  );
}
