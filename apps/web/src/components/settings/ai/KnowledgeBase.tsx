import { useEffect, useState } from "react";
import { db, getSetting, setSetting } from "@/db";
import {
  ALLY_LABEL,
  formatIso,
  IDLE,
  loadAllyBridge,
  loadAllyExport,
  loadLocalBridge,
  renderStatusPill,
  toError,
  type AIProvider,
  type StepState,
} from "./shared";

/** Prepares the library for the AI to search: export, embed, then start. */
export default function KnowledgeBase({ aiProvider }: { aiProvider: AIProvider }) {
  const [allyExportState, setAllyExportState] = useState<StepState>(IDLE);
  const [allyExportResults, setAllyExportResults] = useState<Array<{ file: string; bytes: number }>>([]);
  const [allyEmbedState, setAllyEmbedState] = useState<StepState>(IDLE);
  const [allyStartState, setAllyStartState] = useState<StepState>(IDLE);
  const [allyEmbedOutput, setAllyEmbedOutput] = useState<string | null>(null);
  const [allyStartOutput, setAllyStartOutput] = useState<string | null>(null);
  const [lastAllyExportISO, setLastAllyExportISO] = useState<string | null>(null);
  const [lastAllyEmbedISO, setLastAllyEmbedISO] = useState<string | null>(null);
  const [lastAllyStartISO, setLastAllyStartISO] = useState<string | null>(null);
  const [bootstrapRunning, setBootstrapRunning] = useState(false);

  useEffect(() => {
    void Promise.all([
      getSetting<string>("ally.lastExportISO"),
      getSetting<string>("ally.lastEmbedISO"),
      getSetting<string>("ally.lastStartISO"),
    ]).then(([lastExport, lastEmbed, lastStart]) => {
      setLastAllyExportISO(lastExport ?? null);
      setLastAllyEmbedISO(lastEmbed ?? null);
      setLastAllyStartISO(lastStart ?? null);
    });
  }, []);

  const runExportStep = async (label: string = ALLY_LABEL) => {
    try {
      setAllyExportState({ status: "pending" });
      const { exportAll } = await loadAllyExport();
      const results = await exportAll(label);
      setAllyExportResults(results);
      const iso = new Date().toISOString();
      await setSetting("ally.lastExportISO", iso);
      setLastAllyExportISO(iso);
      setAllyExportState({ status: "success", message: `Exported ${results.length} files.` });
      return true;
    } catch (err) {
      const message = toError(err);
      setAllyExportState({ status: "error", message: "Export failed.", error: message });
      return false;
    }
  };

  const runEmbedStep = async (label: string = ALLY_LABEL) => {
    setAllyEmbedState({ status: "pending" });
    try {
      if (aiProvider === "local") {
        // Build simple corpus: identity titles
        const idents = await db.identities.toArray();
        const texts = idents.map((i) => i.title).filter(Boolean).slice(0, 500);
        const { localEmbed } = await loadLocalBridge();
        const vectors = await localEmbed(texts);
        // Persist to Ally data dir to keep locations consistent
        const payload = JSON.stringify({ label, count: texts.length, dim: vectors[0]?.length ?? 0, texts, vectors });
        const { allyWriteExport } = await loadAllyBridge();
        await allyWriteExport(label, "vectors.json", payload);
        setAllyEmbedOutput(`Embedded ${texts.length} items locally (dim=${vectors[0]?.length ?? 0}).`);
      } else {
        const { allyEmbed } = await loadAllyBridge();
        const output = (await allyEmbed(label)).trim();
        setAllyEmbedOutput(output || null);
      }
      const iso = new Date().toISOString();
      await setSetting("ally.lastEmbedISO", iso);
      setLastAllyEmbedISO(iso);
      setAllyEmbedState({ status: "success", message: "Embed complete." });
      return true;
    } catch (err) {
      const message = toError(err);
      setAllyEmbedState({ status: "error", message: "Embed failed.", error: message });
      return false;
    }
  };

  const runStartStep = async (label: string = ALLY_LABEL) => {
    setAllyStartState({ status: "pending" });
    try {
      if (aiProvider === "local") {
        // For local, write a small KB marker file so UI can confirm state
        const marker = JSON.stringify({ label, startedAt: new Date().toISOString(), provider: "local" });
        const { allyWriteExport } = await loadAllyBridge();
        await allyWriteExport(label, "kb.json", marker);
        setAllyStartOutput("Local KB ready.");
      } else {
        const { allyStartRag } = await loadAllyBridge();
        const output = (await allyStartRag(label)).trim();
        setAllyStartOutput(output || null);
      }
      const iso = new Date().toISOString();
      await setSetting("ally.lastStartISO", iso);
      setLastAllyStartISO(iso);
      setAllyStartState({ status: "success", message: "Knowledge base started." });
      return true;
    } catch (err) {
      const message = toError(err);
      setAllyStartState({ status: "error", message: "Start failed.", error: message });
      return false;
    }
  };

  const handleAllyExportNow = async () => {
    await runExportStep();
  };

  const handleAllyEmbed = async () => {
    await runEmbedStep();
  };

  const handleAllyStart = async () => {
    await runStartStep();
  };

  const handleRunAll = async () => {
    setBootstrapRunning(true);
    try {
      const exportOk = await runExportStep();
      if (!exportOk) return;
      const embedOk = await runEmbedStep();
      if (!embedOk) return;
      await runStartStep();
    } finally {
      setBootstrapRunning(false);
    }
  };

  return (
    <div className="space-y-3 border-t border-zinc-200 pt-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Knowledge base bootstrap</h3>
      <div className="space-y-2">
        <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-zinc-800">1. Export library JSON</div>
              <div className="text-xs text-zinc-500">Last run {formatIso(lastAllyExportISO)}</div>
              {allyExportState.status === "success" && allyExportState.message ? (
                <p className="mt-1 text-xs text-emerald-600">{allyExportState.message}</p>
              ) : null}
            </div>
            {renderStatusPill(allyExportState)}
          </div>
          {allyExportState.status === "error" && allyExportState.error ? (
            <details className="mt-2 text-xs text-rose-700">
              <summary className="cursor-pointer font-semibold">Error details</summary>
              <pre className="mt-1 whitespace-pre-wrap">{allyExportState.error}</pre>
            </details>
          ) : null}
        </div>

        <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-zinc-800">2. Embed library into Ally</div>
              <div className="text-xs text-zinc-500">Last run {formatIso(lastAllyEmbedISO)}</div>
              {allyEmbedState.status === "success" && allyEmbedState.message ? (
                <p className="mt-1 text-xs text-emerald-600">{allyEmbedState.message}</p>
              ) : null}
            </div>
            {renderStatusPill(allyEmbedState)}
          </div>
          {allyEmbedState.status === "error" && allyEmbedState.error ? (
            <details className="mt-2 text-xs text-rose-700">
              <summary className="cursor-pointer font-semibold">Error details</summary>
              <pre className="mt-1 whitespace-pre-wrap">{allyEmbedState.error}</pre>
            </details>
          ) : null}
        </div>

        <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-zinc-800">3. Start knowledge base session</div>
              <div className="text-xs text-zinc-500">Last run {formatIso(lastAllyStartISO)}</div>
              {allyStartState.status === "success" && allyStartState.message ? (
                <p className="mt-1 text-xs text-emerald-600">{allyStartState.message}</p>
              ) : null}
            </div>
            {renderStatusPill(allyStartState)}
          </div>
          {allyStartState.status === "error" && allyStartState.error ? (
            <details className="mt-2 text-xs text-rose-700">
              <summary className="cursor-pointer font-semibold">Error details</summary>
              <pre className="mt-1 whitespace-pre-wrap">{allyStartState.error}</pre>
            </details>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn"
          onClick={handleRunAll}
          disabled={
            bootstrapRunning ||
            allyExportState.status === "pending" ||
            allyEmbedState.status === "pending" ||
            allyStartState.status === "pending"
          }
        >
          {bootstrapRunning ? "Running..." : "Run all (Export -> Embed -> Start)"}
        </button>
        <button
          type="button"
          className="btn-ghost"
          onClick={handleAllyExportNow}
          disabled={allyExportState.status === "pending" || bootstrapRunning}
        >
          Export only
        </button>
        <button
          type="button"
          className="btn-ghost"
          onClick={handleAllyEmbed}
          disabled={allyEmbedState.status === "pending" || bootstrapRunning}
        >
          Embed only
        </button>
        <button
          type="button"
          className="btn-ghost"
          onClick={handleAllyStart}
          disabled={allyStartState.status === "pending" || bootstrapRunning}
        >
          Start KB only
        </button>
      </div>

      {allyExportResults.length ? (
        <div className="overflow-x-auto">
          <table className="min-w-[16rem] text-left text-xs">
            <thead>
              <tr className="text-zinc-500">
                <th className="px-2 py-1">File</th>
                <th className="px-2 py-1 text-right">Bytes</th>
              </tr>
            </thead>
            <tbody>
              {allyExportResults.map((entry) => (
                <tr key={entry.file} className="border-t border-zinc-200">
                  <td className="px-2 py-1 font-mono text-zinc-700">{entry.file}</td>
                  <td className="px-2 py-1 text-right text-zinc-600">{entry.bytes.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {allyEmbedOutput ? (
        <details className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600">
          <summary className="cursor-pointer font-semibold text-zinc-700">Embed output</summary>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-zinc-700">{allyEmbedOutput}</pre>
        </details>
      ) : null}

      {allyStartOutput ? (
        <details className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600">
          <summary className="cursor-pointer font-semibold text-zinc-700">Start output</summary>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-zinc-700">{allyStartOutput}</pre>
        </details>
      ) : null}
    </div>
  );
}
