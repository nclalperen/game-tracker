import { call } from "./call";

export type SecretName = "rawg" | "steam" | "opencritic";

export type SecretStatus = {
  set: boolean;
  /** The last four characters, or null when the key is too short to show any. */
  hint: string | null;
  /** "store" is the Windows Credential Manager; a key saved there wins over "env". */
  source: "store" | "env" | null;
};

export async function secretsStatus(): Promise<Record<SecretName, SecretStatus>> {
  return await call("secrets_status");
}

/** Saving works on Windows only; elsewhere this throws and says which variable to set instead. */
export async function secretsSet(name: SecretName, value: string): Promise<void> {
  await call("secrets_set", { name, value });
}

export async function secretsClear(name: SecretName): Promise<void> {
  await call("secrets_clear", { name });
}

/** RAWG only, because the page calls RAWG itself. Without a key: `DesktopError` with code "missing_key". */
export async function secretsRead(name: "rawg"): Promise<string> {
  return await call("secrets_read", { name });
}
