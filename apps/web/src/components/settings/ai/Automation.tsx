import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import {
  getAutomationSettings,
  saveAutomationSettings,
  type AllyAutomationSettings,
  type AllyLogRow,
} from "@/db";
import { CheckRow, StatusLine, useTask } from "../ui";

const AllyDigestCard = lazy(() => import("@/components/AllyDigest"));

/** The daily digest, when the daily jobs run, and the log they write to. */
export default function Automation() {
  const [settings, setSettings] = useState<AllyAutomationSettings | null>(null);
  const [logs, setLogs] = useState<AllyLogRow[]>([]);
  const { status, busy, run } = useTask();

  const refreshLogs = useCallback(async () => {
    const { getLogs } = await import("@/ally/log");
    setLogs(await getLogs(200));
  }, []);

  useEffect(() => {
    void run("Loading...", async () => {
      setSettings(await getAutomationSettings());
      await refreshLogs();
      return null;
    });
  }, [refreshLogs, run]);

  const update = (patch: Partial<AllyAutomationSettings>) =>
    run("Saving...", async () => {
      setSettings(await saveAutomationSettings(patch));
      return null;
    });

  const clearLogs = () =>
    run("Clearing...", async () => {
      const { clearAllyLogs } = await import("@/ally/log");
      await clearAllyLogs();
      setLogs([]);
      return null;
    });

  const digestOff = !settings?.enabled || !settings.digestEnabled;

  return (
    <>
      <Suspense fallback={<p className="text-sm text-zinc-600">Loading the digest...</p>}>
        <AllyDigestCard
          onUpdate={(next) => {
            setSettings(next);
            void refreshLogs();
          }}
        />
      </Suspense>

      {settings ? (
        <div className="space-y-3 border-t border-zinc-200 pt-4">
          <CheckRow
            label="Run the daily jobs"
            description="Only while the app is open. A missed job runs the next time you open it that day."
            checked={settings.enabled}
            disabled={busy}
            onChange={(enabled) => update({ enabled })}
          />
          <CheckRow
            label="Write a daily digest"
            checked={settings.digestEnabled}
            disabled={busy || !settings.enabled}
            onChange={(digestEnabled) => update({ digestEnabled })}
          />
          <div className="flex flex-wrap gap-3 text-sm">
            <label className="flex flex-col gap-1 font-medium">
              Update what the AI knows at
              <input
                type="time"
                className="input font-normal"
                value={settings.exportEmbedStartTime}
                disabled={!settings.enabled}
                onChange={(event) => update({ exportEmbedStartTime: event.target.value || "22:30" })}
              />
            </label>
            <label className="flex flex-col gap-1 font-medium">
              Write the digest at
              <input
                type="time"
                className="input font-normal"
                value={settings.digestTime}
                disabled={digestOff}
                onChange={(event) => update({ digestTime: event.target.value || "09:00" })}
              />
            </label>
            <label className="flex flex-col gap-1 font-medium">
              Digest about
              <select
                className="input font-normal"
                value={settings.digestScope}
                disabled={digestOff}
                onChange={(event) => update({ digestScope: event.target.value as AllyAutomationSettings["digestScope"] })}
              >
                <option value="coach">What to play next</option>
                <option value="deals">Deals</option>
                <option value="both">Both</option>
              </select>
            </label>
          </div>
          {settings.lastDigestISO ? (
            <p className="text-sm text-zinc-600">
              Last digest: {new Date(settings.lastDigestISO).toLocaleString()}
              {settings.lastDigestStatus === "error" ? ", which failed. See the log below." : "."}
            </p>
          ) : null}
        </div>
      ) : null}
      <StatusLine status={status} />

      <details className="border-t border-zinc-200 pt-4 text-sm">
        <summary className="cursor-pointer font-semibold">Log</summary>
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => void refreshLogs()}>
              Refresh
            </button>
            <button type="button" className="btn-ghost" disabled={busy || logs.length === 0} onClick={clearLogs}>
              Clear
            </button>
          </div>
          {logs.length === 0 ? <p className="text-zinc-600">Nothing logged yet.</p> : null}
          <ul className="max-h-64 space-y-2 overflow-auto">
            {logs.map((entry) => (
              <li key={entry.id ?? entry.atISO}>
                <p>
                  <span className="text-zinc-600">{new Date(entry.atISO).toLocaleString()}</span>{" "}
                  {entry.level === "info" ? null : <strong>{entry.level}: </strong>}
                  {entry.msg}
                </p>
                {entry.ctx ? (
                  <details className="text-zinc-600">
                    <summary className="cursor-pointer">Details</summary>
                    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-xs">
                      {JSON.stringify(entry.ctx, null, 2)}
                    </pre>
                  </details>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      </details>
    </>
  );
}
