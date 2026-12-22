/** True when a website turned the app away. It has no data for us then; nothing is broken. */
export function isSourceRefused(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "source_refused";
}
