/**
 * Loads one of the optional data files, or null if this build ships without it. A missing
 * file does not always mean 404: the desktop app and Vite answer with index.html instead.
 */
export async function fetchDataset<T>(url: string): Promise<T | null> {
  const resp = await fetch(url);
  if (resp.status === 404 || resp.headers.get("content-type")?.includes("text/html")) return null;
  if (!resp.ok) throw new Error(`Failed to load ${url} (${resp.status})`);
  return (await resp.json()) as T;
}
