import { listen } from "@tauri-apps/api/event";
import { addSessionEntry, db, getSessionsEnabledSetting, setSessionsEnabledSetting } from "@/db";
import { isTauri } from "./bridge";
import { call } from "./call";
import { findPlayedGame, type PlayedProgram } from "./matchSession";

type SessionEnded = PlayedProgram & {
  startedAtISO: string;
  endedAtISO: string;
  durationMs: number;
};

/** Older versions kept a list of every program they had seen under this key. */
const SEEN_PROGRAMS_KEY = "sessions.exeMap";

let initialized = false;

/** Stores a session only if tracking is on and the program is a game in the library. */
async function recordSession(session: SessionEnded) {
  if (!(await fetchSessionsEnabled())) return;
  const [identities, library] = await Promise.all([db.identities.toArray(), db.library.toArray()]);
  const identityId = findPlayedGame(session, identities, library);
  if (!identityId) return;
  await addSessionEntry({
    id: crypto.randomUUID(),
    exe: session.exe,
    identityId,
    startedAt: session.startedAtISO,
    endedAt: session.endedAtISO,
    durationMs: session.durationMs,
  });
}

/** Called once at start-up. Turns tracking on only if the user chose that earlier. */
export async function initSessionBridge(): Promise<void> {
  if (initialized || !isTauri) return;
  initialized = true;
  try {
    await db.settings.delete(SEEN_PROGRAMS_KEY);
    await listen<SessionEnded>("session_ended", ({ payload }) => {
      recordSession(payload).catch((error) => console.error("Failed to record a session", error));
    });
    if (await fetchSessionsEnabled()) await call("sessions_enable_cmd", { enable: true });
  } catch (error) {
    console.error("Failed to start session tracking", error);
  }
}

/** False on macOS and Linux and in the browser, where the switch should say "Windows only". */
export async function sessionTrackingSupported(): Promise<boolean> {
  return isTauri && (await call<boolean>("sessions_supported_cmd"));
}

/** Whether the user turned tracking on. Off unless they did. */
export async function fetchSessionsEnabled(): Promise<boolean> {
  return (await getSessionsEnabledSetting()) ?? false;
}

/** For the switch in Settings. Throws if tracking cannot be turned on, and then saves nothing. */
export async function setSessionsEnabled(enable: boolean): Promise<void> {
  await call("sessions_enable_cmd", { enable });
  await setSessionsEnabledSetting(enable);
}

/** For the "delete history" button. Leaves the switch as it is. */
export async function deleteSessionHistory(): Promise<void> {
  await db.transaction("rw", db.sessions, db.settings, async () => {
    await db.sessions.clear();
    await db.settings.delete(SEEN_PROGRAMS_KEY);
  });
}
