import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import {
  getAutomationSettings,
  saveAutomationSettings,
  type AllyAutomationSettings,
  type AllyLogRow,
} from "@/db";
import { ALLY_LABEL, formatIso, IDLE, loadAllyLog, loadAllyRunbook, type StepState } from "./shared";

const AllyDigestCard = lazy(() => import("@/components/AllyDigest"));

/** The daily digest, the nightly export loop, and the log both write to. */
export default function Automation() {
  const [automationSettings, setAutomationSettings] = useState<AllyAutomationSettings | null>(null);
  const [automationLoaded, setAutomationLoaded] = useState(false);
  const [automationSaving, setAutomationSaving] = useState(false);
  const [automationRunState, setAutomationRunState] = useState<StepState>(IDLE);
  const [allyLogs, setAllyLogs] = useState<AllyLogRow[]>([]);
  const [logsLoaded, setLogsLoaded] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [logsExpanded, setLogsExpanded] = useState(false);

  const refreshLogs = useCallback(async () => {
    setLogsLoaded(false);
    try {
      const { getLogs } = await loadAllyLog();
      setAllyLogs(await getLogs(200));
      setLogsError(null);
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : String(err));
    } finally {
      setLogsLoaded(true);
    }
  }, []);

  useEffect(() => {
    getAutomationSettings()
      .then(setAutomationSettings)
      .catch((err) => console.warn("Failed to load automation settings:", err))
      .finally(() => setAutomationLoaded(true));
    void refreshLogs();
  }, [refreshLogs]);

  const updateAutomation = useCallback(
    async (patch: Partial<AllyAutomationSettings>) => {
      try {
        setAutomationSaving(true);
        const updated = await saveAutomationSettings(patch);
        setAutomationSettings(updated);
      } catch (err) {
        console.warn("Failed to update automation settings:", err);
      } finally {
        setAutomationSaving(false);
      }
    },
    [],
  );

  const handleAutomationRun = useCallback(async () => {
    try {
      setAutomationRunState({ status: "pending" });
      const { runExportEmbedStart } = await loadAllyRunbook();
      await runExportEmbedStart(ALLY_LABEL);
      const stamp = new Date().toISOString();
      await updateAutomation({
        lastExportISO: stamp,
        lastEmbedISO: stamp,
        lastStartISO: stamp,
      });
      setAutomationRunState({ status: "success", message: "Export->Embed->Start completed." });
      await refreshLogs();
    } catch (err) {
      setAutomationRunState({
        status: "error",
        message: "Automation run failed.",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }, [refreshLogs, updateAutomation]);

  const handleAutomationUpdated = useCallback(
    async (settings: AllyAutomationSettings) => {
      setAutomationSettings(settings);
      await refreshLogs();
    },
    [refreshLogs],
  );

  const handleClearLogs = useCallback(async () => {
    const { clearAllyLogs } = await loadAllyLog();
    await clearAllyLogs();
    setAllyLogs([]);
    setLogsLoaded(true);
    setLogsError(null);
  }, []);

  return (
    <>
      <Suspense fallback={<p className="text-sm text-zinc-600">Loading the digest...</p>}>
        <AllyDigestCard onUpdate={handleAutomationUpdated} />
      </Suspense>

      <div className="space-y-3 border-t border-zinc-200 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Automations</h3>
          {automationSaving ? <span className="text-xs text-zinc-500">Saving...</span> : null}
        </div>
        {!automationLoaded ? (
          <p className="text-xs text-zinc-500">Loading automation settings...</p>
        ) : (
          <>
            <label className="inline-flex items-center gap-2 text-sm text-zinc-700">
              <input
                type="checkbox"
                checked={Boolean(automationSettings?.enabled)}
                onChange={(event) => {
                  void updateAutomation({ enabled: event.target.checked });
                }}
                disabled={automationSaving}
              />
              <span>Enable nightly export/embed/start loop</span>
            </label>
            <div className="grid gap-3 md:grid-cols-2">
              <label className="flex flex-col text-sm text-zinc-700">
                <span className="font-medium">Export / Embed / Start time</span>
                <input
                  type="time"
                  className="input mt-1"
                  value={automationSettings?.exportEmbedStartTime ?? "22:30"}
                  onChange={(event) => {
                    const value = event.target.value || "22:30";
                    void updateAutomation({ exportEmbedStartTime: value });
                  }}
                  disabled={!automationSettings?.enabled || automationSaving}
                />
              </label>
              <label className="flex flex-col text-sm text-zinc-700">
                <span className="font-medium">Digest time</span>
                <input
                  type="time"
                  className="input mt-1"
                  value={automationSettings?.digestTime ?? "09:00"}
                  onChange={(event) => {
                    const value = event.target.value || "09:00";
                    void updateAutomation({ digestTime: value });
                  }}
                  disabled={!automationSettings?.enabled || automationSaving}
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-sm text-zinc-700">
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={Boolean(automationSettings?.digestEnabled)}
                  onChange={(event) => {
                    void updateAutomation({ digestEnabled: event.target.checked });
                  }}
                  disabled={!automationSettings?.enabled || automationSaving}
                />
                <span>Daily digest</span>
              </label>
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={Boolean(automationSettings?.digestAllowWeb)}
                  onChange={(event) => {
                    void updateAutomation({ digestAllowWeb: event.target.checked });
                  }}
                  disabled={
                    !automationSettings?.enabled ||
                    !automationSettings?.digestEnabled ||
                    automationSaving
                  }
                />
                <span>Allow web fallback</span>
              </label>
              <label className="inline-flex items-center gap-2">
                <span className="font-medium">Scope</span>
                <select
                  className="input"
                  value={automationSettings?.digestScope ?? "coach"}
                  onChange={(event) => {
                    const scope = event.target.value as AllyAutomationSettings["digestScope"];
                    void updateAutomation({ digestScope: scope });
                  }}
                  disabled={
                    !automationSettings?.enabled ||
                    !automationSettings?.digestEnabled ||
                    automationSaving
                  }
                >
                  <option value="coach">Coach (play next)</option>
                  <option value="deals">Deals</option>
                  <option value="both">Both</option>
                </select>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn"
                onClick={handleAutomationRun}
                disabled={automationRunState.status === "pending"}
              >
                {automationRunState.status === "pending"
                  ? "Running..."
                  : "Run Export -> Embed -> Start now"}
              </button>
              {automationRunState.status === "success" && automationRunState.message ? (
                <span className="text-xs text-emerald-600">{automationRunState.message}</span>
              ) : null}
              {automationRunState.status === "error" && automationRunState.error ? (
                <span className="text-xs text-rose-600">
                  {automationRunState.message} {automationRunState.error}
                </span>
              ) : null}
            </div>
            <div className="grid gap-2 text-xs text-zinc-500 md:grid-cols-2">
              <div>Last export: {formatIso(automationSettings?.lastExportISO)}</div>
              <div>Last embed: {formatIso(automationSettings?.lastEmbedISO)}</div>
              <div>Last start: {formatIso(automationSettings?.lastStartISO)}</div>
              <div className="flex items-center gap-2">
                <span>Last digest: {formatIso(automationSettings?.lastDigestISO)}</span>
                {automationSettings?.lastDigestISO ? (
                  <span
                    className={
                      automationSettings?.lastDigestStatus === "error"
                        ? "rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700"
                        : "rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700"
                    }
                  >
                    {(automationSettings?.lastDigestStatus ?? "ok").toUpperCase()}
                  </span>
                ) : null}
              </div>
            </div>
          </>
        )}
      </div>

      <div className="border-t border-zinc-200 pt-3">
        <details
          className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2"
          open={logsExpanded}
          onToggle={(event) => setLogsExpanded(event.currentTarget.open)}
        >
          <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-zinc-500">
            Automation logs
          </summary>
          <div className="mt-2 space-y-2 text-xs text-zinc-600">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => void refreshLogs()}
                disabled={!logsLoaded}
              >
                Refresh
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => void handleClearLogs()}
                disabled={!logsLoaded || allyLogs.length === 0}
              >
                Clear
              </button>
              {logsError ? <span className="text-rose-600">{logsError}</span> : null}
            </div>
            {!logsLoaded ? (
              <p className="text-xs text-zinc-500">Loading logs...</p>
            ) : allyLogs.length === 0 ? (
              <p className="text-xs text-zinc-500">No log entries yet.</p>
            ) : (
              <ul className="max-h-48 space-y-1 overflow-auto rounded border border-zinc-200 bg-white p-2">
                {allyLogs.map((entry) => (
                  <li
                    key={entry.id ?? entry.atISO}
                    className="space-y-1 border-b border-zinc-100 pb-1 last:border-0"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-zinc-700">
                        {new Date(entry.atISO).toLocaleString()}
                      </span>
                      <span
                        className={
                          entry.level === "error"
                            ? "rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700"
                            : entry.level === "warn"
                            ? "rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-700"
                            : "rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700"
                        }
                      >
                        {entry.level.toUpperCase()}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-600">{entry.msg}</div>
                    {entry.ctx ? (
                      <details className="text-[10px] text-zinc-500">
                        <summary className="cursor-pointer">Context</summary>
                        <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-zinc-100 p-2 text-[10px] text-zinc-700">
                          {JSON.stringify(entry.ctx, null, 2)}
                        </pre>
                      </details>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </details>
      </div>
    </>
  );
}
