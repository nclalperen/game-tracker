import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import {
  clearSessionHistory,
  db,
  getRecentAllyLogs,
  getRecentDigests,
  getSessionsEnabledSetting,
  getSetting,
  setSetting,
} from "@/db";
import { isTauri, packDiagnostics } from "@/desktop/bridge";
import { setSessionsEnabled } from "@/desktop/sessionBridge";
import { getConsoleBufferSnapshot } from "@/utils/consoleBuffer";
import { withoutUrlParameters } from "@/utils/redact";
import { CheckRow, SettingRow, SettingsCard, StatusLine, useTask } from "./ui";

function PlayTrackingCard() {
  const [enabled, setEnabled] = useState(false);
  const [count, setCount] = useState(0);
  const { status, busy, run } = useTask();

  const refresh = async () => {
    const [stored, sessions] = await Promise.all([getSessionsEnabledSetting(), db.sessions.count()]);
    setEnabled(stored === true);
    setCount(sessions);
  };
  useEffect(() => {
    void (async () => {
      // The desktop side starts with tracking on whatever was chosen, so apply the
      // choice before showing it. Off unless the user has turned it on.
      if (isTauri) await setSessionsEnabled((await getSessionsEnabledSetting()) === true);
      await refresh();
    })();
  }, []);

  const toggle = (next: boolean) =>
    run("Saving...", async () => {
      await setSessionsEnabled(next);
      await refresh();
      if ((await getSessionsEnabledSetting()) !== next) {
        throw new Error("Play tracking could not be changed. Restart the app and try again.");
      }
      return next ? "Play tracking is on." : "Play tracking is off.";
    });

  const deleteHistory = () =>
    run("Deleting...", async () => {
      await clearSessionHistory();
      await refresh();
      return "Your play history was deleted.";
    });

  return (
    <SettingsCard title="Play tracking">
      <CheckRow
        label="Record when I play"
        description="Notes which game is running, and for how long. Windows only. The history stays on this device."
        checked={enabled}
        disabled={!isTauri || busy}
        onChange={toggle}
      />
      <SettingRow
        title="Play history"
        description={`${count.toLocaleString()} ${count === 1 ? "session" : "sessions"} recorded. Deleting can't be undone.`}
      >
        <button
          type="button"
          className="btn-ghost disabled:opacity-50"
          disabled={busy || count === 0}
          onClick={deleteHistory}
        >
          Delete play history
        </button>
      </SettingRow>
      <StatusLine status={status} />
    </SettingsCard>
  );
}

function TroubleshootingCard() {
  const [logSlow, setLogSlow] = useState(false);
  const [mockCovers, setMockCovers] = useState(() => localStorage.getItem("igdb_enabled") === "1");
  const { status, busy, run } = useTask();

  useEffect(() => {
    void getSetting<boolean>("dev.logPerf").then((value) => setLogSlow(Boolean(value)));
  }, []);

  const exportDiagnostics = () =>
    run("Collecting...", async () => {
      const [logs, digests, settings, appVersion] = await Promise.all([
        getRecentAllyLogs(500),
        getRecentDigests(20),
        db.settings.toArray(),
        getVersion().catch(() => undefined),
      ]);
      const { allyVersion } = await import("@/desktop/allyBridge");
      const contents = {
        logs,
        digests,
        settings,
        versions: { appVersion, allyVersion: await allyVersion().catch(() => undefined) },
        console: getConsoleBufferSnapshot(50),
      };
      const path = await packDiagnostics(JSON.parse(withoutUrlParameters(JSON.stringify(contents))));
      return `Saved to ${path}.`;
    });

  return (
    <SettingsCard title="Troubleshooting">
      {isTauri ? (
        <SettingRow
          title="Diagnostics file"
          description="Collects logs, recent digests and settings into a zip. Your keys are not in it."
        >
          <button type="button" className="btn-ghost" disabled={busy} onClick={exportDiagnostics}>
            Save diagnostics
          </button>
        </SettingRow>
      ) : null}
      <CheckRow
        label="Log slow database work"
        description="Writes anything over 20 ms to the developer console."
        checked={logSlow}
        onChange={(checked) => {
          setLogSlow(checked);
          void setSetting("dev.logPerf", checked);
        }}
      />
      <CheckRow
        label="Use placeholder IGDB covers"
        description="For development. Shows stand-in images instead of real covers."
        checked={mockCovers}
        onChange={(checked) => {
          setMockCovers(checked);
          localStorage.setItem("igdb_enabled", checked ? "1" : "0");
        }}
      />
      <StatusLine status={status} />
    </SettingsCard>
  );
}

export default function AdvancedSection() {
  return (
    <>
      <PlayTrackingCard />
      <TroubleshootingCard />
    </>
  );
}
