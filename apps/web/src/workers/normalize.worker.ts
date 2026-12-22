/// <reference lib="webworker" />

import { canonicalPlatform, normalizeTitle, parseCSVTable, type CsvTable } from "@tracker/core";

type WorkerPayloadMap = {
  normalizeTitle: { input: string };
  mcKey: { title: string; platform?: string | null; url?: string | null };
  parseCsv: { text: string; as?: "list" | "table" };
  fuzzyScore: { source: string; target: string };
};

type WorkerResultMap = {
  normalizeTitle: string;
  mcKey: string;
  parseCsv: CsvTable;
  fuzzyScore: number;
};

type WorkerRequest = {
  id: number;
  type: keyof WorkerPayloadMap;
  payload: WorkerPayloadMap[keyof WorkerPayloadMap];
};

type WorkerResponse =
  | { id: number; ok: true; result: WorkerResultMap[keyof WorkerResultMap] }
  | { id: number; ok: false; error: string };

const ctx: DedicatedWorkerGlobalScope = self as DedicatedWorkerGlobalScope;

ctx.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const { id, type, payload } = event.data;
  Promise.resolve(handleRequest(type, payload as any))
    .then((result) => {
      ctx.postMessage({ id, ok: true, result } as WorkerResponse);
    })
    .catch((error: unknown) => {
      const message =
        error instanceof Error ? error.message : typeof error === "string" ? error : "Worker failure";
      ctx.postMessage({ id, ok: false, error: message } as WorkerResponse);
    });
};

async function handleRequest<T extends keyof WorkerPayloadMap>(
  type: T,
  payload: WorkerPayloadMap[T],
): Promise<WorkerResultMap[T]> {
  switch (type) {
    case "normalizeTitle":
      return normalizeTitle((payload as WorkerPayloadMap["normalizeTitle"]).input ?? "") as WorkerResultMap[T];
    case "mcKey":
      return computeMcKey(payload as WorkerPayloadMap["mcKey"]) as WorkerResultMap[T];
    case "parseCsv": {
      const { text, as } = payload as WorkerPayloadMap["parseCsv"];
      return parseCSVTable(text, as) as WorkerResultMap[T];
    }
    case "fuzzyScore":
      return computeFuzzyScore(payload as WorkerPayloadMap["fuzzyScore"]) as WorkerResultMap[T];
    default:
      throw new Error(`Unsupported worker task: ${String(type)}`);
  }
}

function computeMcKey(payload: WorkerPayloadMap["mcKey"]): string {
  const { title, platform, url } = payload;
  const normalized = normalizeTitle(title ?? "");
  const host = tryParseHost(url);
  const canonical = canonicalPlatform(platform ?? undefined, host, undefined);
  return `${normalized}|${canonical}`;
}

function tryParseHost(url?: string | null): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function computeFuzzyScore(payload: WorkerPayloadMap["fuzzyScore"]): number {
    const source = normalizeTitle(payload.source ?? "");
    const target = normalizeTitle(payload.target ?? "");
    if (!source && !target) return 1;
    if (!source || !target) return 0;
    if (source === target) return 1;
    const distance = levenshtein(source, target);
    const maxLen = Math.max(source.length, target.length);
    if (maxLen === 0) return 1;
    const score = 1 - distance / maxLen;
    return score < 0 ? 0 : score;
}

function levenshtein(a: string, b: string): number {
  const aLen = a.length;
  const bLen = b.length;
  if (aLen === 0) return bLen;
  if (bLen === 0) return aLen;

  const prev = new Array<number>(aLen + 1);
  const curr = new Array<number>(aLen + 1);

  for (let i = 0; i <= aLen; i += 1) {
    prev[i] = i;
  }

  for (let i = 1; i <= bLen; i += 1) {
    curr[0] = i;
    const bChar = b.charCodeAt(i - 1);
    for (let j = 1; j <= aLen; j += 1) {
      const cost = a.charCodeAt(j - 1) === bChar ? 0 : 1;
      curr[j] = Math.min(
        curr[j - 1] + 1,
        prev[j] + 1,
        prev[j - 1] + cost,
      );
    }
    for (let j = 0; j <= aLen; j += 1) {
      prev[j] = curr[j];
    }
  }

  return prev[aLen];
}

export {};
