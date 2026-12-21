import { allyChat, ollamaStatus } from "./allyBridge";

/**
 * Keeps the Settings page's "local" choice working now that the app no longer brings its
 * own models: both choices talk to the user's Ollama. Delete this file with that choice.
 */
export type LocalDetect = {
  chat_path: string;
  embed_path: string;
  chat_exists: boolean;
  embed_exists: boolean;
  found?: string[];
};

export async function localChat(prompt: string): Promise<string> {
  return await allyChat("local", prompt);
}

export async function localEmbed(_texts: string[]): Promise<number[][]> {
  throw new Error("Embeddings are no longer used. The AI reads your exported library directly.");
}

export async function localDetect(): Promise<LocalDetect> {
  const { model, models } = await ollamaStatus();
  return { chat_path: model ?? "", chat_exists: model !== null, embed_path: "", embed_exists: false, found: models };
}
