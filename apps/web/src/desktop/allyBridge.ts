import { invoke } from '@tauri-apps/api/core';
import { call } from './call';

export async function allyVersion(): Promise<string> {
  return await invoke<string>('ally_version_cmd');
}

export async function allyGetDataDir(): Promise<string> {
  return await invoke<string>('ally_get_data_dir');
}

export async function allyWriteExport(label: string, filename: string, contents: string): Promise<number> {
  return await invoke<number>('ally_write_export', { label, filename, contents });
}

export async function allyEmbed(label: string = 'my_library'): Promise<string> {
  return await invoke<string>('ally_embed_cmd', { label });
}

export async function allyStartRag(label: string = 'my_library'): Promise<string> {
  return await invoke<string>('ally_start_rag_cmd', { label });
}

/** The AI features use an Ollama the user installed. Not running is a normal state to show, not an error. */
export type OllamaStatus = {
  running: boolean;
  /** Installed models that can chat. */
  models: string[];
  /** The model that answers, or null when there is none yet. */
  model: string | null;
};

export async function ollamaStatus(): Promise<OllamaStatus> {
  return await invoke<OllamaStatus>('ollama_status');
}

/**
 * Asks the user's Ollama. Fails with a `DesktopError` whose code is "ollama_not_running"
 * or "ollama_no_model" when there is nothing to ask. Every question stands on its own and
 * there is no web access, so `session` and `allowWeb` change nothing.
 */
export async function allyChat(_session: string, message: string, _allowWeb = false): Promise<string> {
  return await call<string>('ally_chat_cmd', { message });
}
