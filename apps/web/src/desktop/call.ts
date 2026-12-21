import { invoke } from "@tauri-apps/api/core";

/** A failed desktop command. `code` is set when the page should react to it in its own way. */
export class DesktopError extends Error {
  readonly code: string | null;
  readonly provider: string | null;

  constructor(reason: unknown) {
    const { code, provider, message } = (typeof reason === "object" && reason ? reason : {}) as Record<string, unknown>;
    super(typeof message === "string" ? message : String(reason));
    this.name = "DesktopError";
    this.code = typeof code === "string" ? code : null;
    this.provider = typeof provider === "string" ? provider : null;
  }
}

/** Runs a desktop command. Tauri rejects with bare strings and objects; this throws real errors. */
export async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (reason) {
    throw new DesktopError(reason);
  }
}
