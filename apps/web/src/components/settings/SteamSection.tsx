import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getSetting, setSetting } from "@/db";
import { isTauri } from "@/desktop/bridge";
import { ensureSteamId, getOwnedGames, getSteamProfile } from "@/desktop/steamBridge";
import { useKeyStatuses } from "@/state/apiKeys";
import { setSteamRegion } from "@/state/steamRegion";
import { describeSteamError } from "@/utils/steamErrors";
import KeyPrompt from "@/components/KeyPrompt";
import { SettingsCard, StatusLine, useTask } from "./ui";
import { UserError } from "@/utils/userError";

const REGIONS = [
  { value: "us", label: "United States" },
  { value: "gb", label: "United Kingdom" },
  { value: "eu", label: "Eurozone" },
  { value: "de", label: "Germany" },
  { value: "fr", label: "France" },
  { value: "tr", label: "Turkey" },
  { value: "jp", label: "Japan" },
  { value: "au", label: "Australia" },
  { value: "br", label: "Brazil" },
];

const LANGUAGES = [
  { value: "en", label: "English" },
  { value: "de", label: "German" },
  { value: "fr", label: "French" },
  { value: "es", label: "Spanish" },
  { value: "pt", label: "Portuguese" },
  { value: "ru", label: "Russian" },
  { value: "tr", label: "Turkish" },
  { value: "ja", label: "Japanese" },
  { value: "zh-cn", label: "Chinese (Simplified)" },
];

/** A store preference, kept in the database and in the localStorage copy older code reads. */
function useStorePreference(
  settingKey: string,
  storageKey: string,
  fallback: string,
  save = async (next: string) => {
    localStorage.setItem(storageKey, next);
    await setSetting(settingKey, next);
  },
) {
  const [value, setValue] = useState(() => (localStorage.getItem(storageKey) || fallback).toLowerCase());
  useEffect(() => {
    void getSetting<string>(settingKey).then((stored) => {
      if (stored) setValue(stored.toLowerCase());
    });
  }, [settingKey]);
  const update = (next: string) => {
    setValue(next);
    void save(next);
  };
  return [value, update] as const;
}

function StoreSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: typeof REGIONS;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <select className="select" value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function AccountCard() {
  const navigate = useNavigate();
  const [input, setInput] = useState("");
  const [savedId, setSavedId] = useState<string | null>(null);
  const { status, busy, run } = useTask();

  useEffect(() => {
    void getSetting<string>("steam.myId").then((id) => {
      if (!id) return;
      setInput(id);
      setSavedId(id);
    });
  }, []);

  const withSteamErrors = async (task: () => Promise<string>, fallback: string) => {
    try {
      return await task();
    } catch (error) {
      throw new UserError(describeSteamError(error, fallback), error);
    }
  };

  const save = () =>
    run("Looking up your profile...", () =>
      withSteamErrors(async () => {
        const { id } = await ensureSteamId(input);
        await setSetting("steam.myId", id);
        setSavedId(id);
        setInput(id);
        return `Saved. Your Steam ID is ${id}.`;
      }, "Your Steam profile could not be saved."),
    );

  const check = () =>
    run("Asking Steam...", () =>
      withSteamErrors(async () => {
        const id = savedId as string;
        const profile = await getSteamProfile(id);
        const { length } = await getOwnedGames(id, true);
        const found = length
          ? `Steam lists ${length} ${length === 1 ? "game" : "games"}.`
          : "Steam lists no games. Check that game details are public on your profile.";
        return `Connected as ${profile.personaName || id}. ${found}`;
      }, "The Steam check failed."),
    );

  return (
    <SettingsCard title="Your Steam account" description="Used to import the games you own, your playtime and your wishlist.">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (input.trim() && !busy) void save();
        }}
      >
        <label className="flex min-w-0 flex-1 basis-64 flex-col gap-1 text-sm">
          <span className="font-medium">Profile link or Steam ID</span>
          <input
            className="input"
            autoComplete="off"
            placeholder="https://steamcommunity.com/id/yourname"
            value={input}
            onChange={(event) => setInput(event.target.value)}
          />
        </label>
        <button type="submit" className="btn disabled:opacity-50" disabled={busy || !input.trim()}>
          Save
        </button>
      </form>
      {savedId ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn" onClick={() => navigate("/", { state: { openImport: true } })}>
            Import my games
          </button>
          <button type="button" className="btn-ghost" disabled={busy} onClick={check}>
            Check the connection
          </button>
        </div>
      ) : null}
      <StatusLine status={status} />
    </SettingsCard>
  );
}

export default function SteamSection() {
  const { statuses } = useKeyStatuses();
  // Decided once, so the prompt stays to show its result after the key is saved.
  const [needsKey, setNeedsKey] = useState<boolean | null>(null);
  if (statuses && needsKey === null) setNeedsKey(!statuses.steam.set);
  const [region, setRegion] = useStorePreference("steam.region", "steam_cc", "us", setSteamRegion);
  const [language, setLanguage] = useStorePreference("steam.lang", "steam_lang", "en");

  return (
    <>
      {isTauri ? (
        <>
          {needsKey ? (
            <KeyPrompt
              provider="steam"
              title="First, add your Steam key"
              description="Steam gives every account a free key. The app needs it to read your games."
            />
          ) : null}
          <AccountCard />
        </>
      ) : (
        <SettingsCard
          title="Your Steam account"
          description="Importing from Steam needs the desktop app, because Steam does not allow it from a browser."
        />
      )}
      <SettingsCard title="Steam store" description="Sets which prices and descriptions are shown.">
        <div className="grid gap-3 sm:grid-cols-2">
          <StoreSelect label="Region" value={region} options={REGIONS} onChange={setRegion} />
          <StoreSelect label="Language" value={language} options={LANGUAGES} onChange={setLanguage} />
        </div>
      </SettingsCard>
    </>
  );
}
