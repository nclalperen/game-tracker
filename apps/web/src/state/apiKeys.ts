import { useEffect, useState } from "react";
import { db } from "@/db";
import { isTauri } from "@/desktop/bridge";
import {
  secretsClear,
  secretsRead,
  secretsSet,
  secretsStatus,
  type SecretName,
  type SecretStatus,
} from "@/desktop/secretsBridge";

/**
 * API keys the user enters in the app.
 *
 * Desktop: the native side keeps them in the Windows Credential Manager. This
 * page can set or remove any key, but can only read RAWG's, because RAWG is the
 * one service it calls itself.
 *
 * Browser: only RAWG works here. Its key is plain text in IndexedDB, or in
 * sessionStorage if the user wants it forgotten when the tab closes. Anything
 * able to run script on this origin, or read the browser profile, can read it.
 */
export type KeyName = SecretName;

export type KeyStatus = Omit<SecretStatus, "source"> & {
  /** Where the key comes from. "build" means it was compiled into this copy. */
  source: SecretStatus["source"] | "build";
};

export type KeyStatuses = Record<KeyName, KeyStatus>;

const BUILD_RAWG_KEY = (import.meta.env.VITE_RAWG_KEY as string | undefined) || null;
const SESSION_KEY = "gt.key.rawg";
const CHANGED_EVENT = "gt:keys-changed";
const NOT_SET: KeyStatus = { set: false, hint: null, source: null };

const PROVIDER_LABELS: Record<KeyName, string> = {
  rawg: "RAWG",
  steam: "Steam",
  opencritic: "OpenCritic",
};

export class MissingKeyError extends Error {
  readonly code = "missing_key";
  constructor(readonly provider: KeyName) {
    super(`Add your ${PROVIDER_LABELS[provider]} key in Settings, under Keys and data.`);
    this.name = "MissingKeyError";
  }
}

/** True for our own error and for the `DesktopError` a native command fails with. */
export function isMissingKeyError(error: unknown, provider?: KeyName): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, provider: failed } = error as { code?: unknown; provider?: unknown };
  return code === "missing_key" && (!provider || failed === provider);
}

export function canStoreKey(name: KeyName): boolean {
  return isTauri || name === "rawg";
}

function hintFor(value: string): string | null {
  return value.length >= 16 ? value.slice(-4) : null;
}

async function readBrowserKey(): Promise<string | null> {
  return sessionStorage.getItem(SESSION_KEY) ?? (await db.apiKeys.get("rawg"))?.value ?? null;
}

export async function getKeyStatuses(): Promise<KeyStatuses> {
  const statuses: KeyStatuses = { rawg: NOT_SET, steam: NOT_SET, opencritic: NOT_SET };
  if (isTauri) {
    Object.assign(statuses, await secretsStatus());
  } else {
    const key = await readBrowserKey();
    if (key) statuses.rawg = { set: true, hint: hintFor(key), source: "store" };
  }
  if (!statuses.rawg.set && BUILD_RAWG_KEY) {
    statuses.rawg = { set: true, hint: null, source: "build" };
  }
  return statuses;
}

async function readDesktopKey(): Promise<string | null> {
  try {
    return await secretsRead("rawg");
  } catch (error) {
    if (isMissingKeyError(error)) return null;
    throw error;
  }
}

/** The key for RAWG requests. One the user saved wins over one built into the app. */
export async function getRawgKey(): Promise<string | null> {
  return (await (isTauri ? readDesktopKey() : readBrowserKey())) || BUILD_RAWG_KEY;
}

function notifyChanged() {
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

export async function saveKey(
  name: KeyName,
  value: string,
  options: { forgetOnClose?: boolean } = {},
): Promise<void> {
  if (isTauri) {
    await secretsSet(name, value);
  } else {
    if (!canStoreKey(name)) throw new Error("This key can only be used in the desktop app.");
    sessionStorage.removeItem(SESSION_KEY);
    await db.apiKeys.delete(name);
    if (options.forgetOnClose) sessionStorage.setItem(SESSION_KEY, value);
    else await db.apiKeys.put({ name, value });
  }
  notifyChanged();
}

export async function removeKey(name: KeyName): Promise<void> {
  if (isTauri) {
    await secretsClear(name);
  } else {
    sessionStorage.removeItem(SESSION_KEY);
    await db.apiKeys.delete(name);
  }
  notifyChanged();
}

/** Remove every key the user saved. Keys from the environment or the build stay. */
export async function removeSavedKeys(): Promise<void> {
  const statuses = await getKeyStatuses();
  for (const name of Object.keys(statuses) as KeyName[]) {
    if (statuses[name].source === "store") await removeKey(name);
  }
}

export function useKeyStatuses(): { statuses: KeyStatuses | null; error: string | null } {
  const [state, setState] = useState<{ statuses: KeyStatuses | null; error: string | null }>({
    statuses: null,
    error: null,
  });
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      getKeyStatuses().then(
        (statuses) => !cancelled && setState({ statuses, error: null }),
        (error) => {
          console.error("Could not read key status", error);
          if (!cancelled) setState({ statuses: null, error: "The app could not check your saved keys." });
        },
      );
    };
    load();
    window.addEventListener(CHANGED_EVENT, load);
    return () => {
      cancelled = true;
      window.removeEventListener(CHANGED_EVENT, load);
    };
  }, []);
  return state;
}
