import { useState } from "react";
import { db } from "@/db";
import { IDLE, loadLocalBridge, renderStatusPill, toError, type StepState } from "./shared";

export default function LocalModelTests() {
  const [localChatState, setLocalChatState] = useState<StepState>(IDLE);
  const [localChatOutput, setLocalChatOutput] = useState<string | null>(null);
  const [localEmbedState, setLocalEmbedState] = useState<StepState>(IDLE);
  const [localEmbedSummary, setLocalEmbedSummary] = useState<string | null>(null);

  const handleLocalChatTest = async () => {
    try {
      setLocalChatState({ status: "pending" });
      const { localChat } = await loadLocalBridge();
      const reply = await localChat("Hello! Please confirm the local model is online.");
      setLocalChatOutput(reply);
      setLocalChatState({ status: "success", message: "Reply received." });
    } catch (err) {
      setLocalChatState({ status: "error", message: "Local chat failed.", error: toError(err) });
    }
  };

  const handleLocalEmbedTest = async () => {
    try {
      setLocalEmbedState({ status: "pending" });
      const sample = await db.identities.orderBy("title").limit(3).toArray();
      const texts = sample.length ? sample.map((entry) => entry.title ?? "") : ["Sample text", "Another sample", "Final sample"];
      const { localEmbed } = await loadLocalBridge();
      const vectors = await localEmbed(texts);
      const dim = vectors[0]?.length ?? 0;
      setLocalEmbedSummary(`Generated ${vectors.length} vectors (dim ${dim}).`);
      setLocalEmbedState({ status: "success", message: "Embeddings generated." });
    } catch (err) {
      setLocalEmbedState({ status: "error", message: "Local embedding failed.", error: toError(err) });
    }
  };

  return (
    <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Local sanity checks</h3>
      <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-ghost"
            onClick={handleLocalChatTest}
            disabled={localChatState.status === "pending"}
          >
            {localChatState.status === "pending" ? "Testing chat..." : "Test local chat"}
          </button>
          {renderStatusPill(localChatState)}
          {localChatState.message ? (
            <span className="text-xs text-zinc-500">{localChatState.message}</span>
          ) : null}
        </div>
        {localChatState.status === "error" && localChatState.error ? (
          <details className="mt-1 text-xs text-rose-700">
            <summary className="cursor-pointer font-semibold">Chat error</summary>
            <pre className="mt-1 whitespace-pre-wrap">{localChatState.error}</pre>
          </details>
        ) : null}
        {localChatOutput ? (
          <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-700">
            {localChatOutput}
          </pre>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-ghost"
            onClick={handleLocalEmbedTest}
            disabled={localEmbedState.status === "pending"}
          >
            {localEmbedState.status === "pending" ? "Computing embeddings..." : "Test local embedding"}
          </button>
          {renderStatusPill(localEmbedState)}
          {localEmbedState.message ? (
            <span className="text-xs text-zinc-500">{localEmbedState.message}</span>
          ) : null}
        </div>
        {localEmbedState.status === "error" && localEmbedState.error ? (
          <details className="mt-1 text-xs text-rose-700">
            <summary className="cursor-pointer font-semibold">Embedding error</summary>
            <pre className="mt-1 whitespace-pre-wrap">{localEmbedState.error}</pre>
          </details>
        ) : null}
        {localEmbedSummary ? (
          <p className="mt-1 text-xs text-emerald-600">{localEmbedSummary}</p>
        ) : null}
      </div>
  );
}
