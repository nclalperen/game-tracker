import { useState } from "react";
import {
  IDLE,
  loadAllyBridge,
  loadAllySession,
  loadLocalBridge,
  renderStatusPill,
  toError,
  type AIProvider,
  type StepState,
} from "./shared";

export default function ChatTest({ aiProvider }: { aiProvider: AIProvider }) {
  const [chatSession, setChatSession] = useState<string | null>(null);
  const [chatInput, setChatInput] = useState("");
  const [chatState, setChatState] = useState<StepState>(IDLE);
  const [chatHistory, setChatHistory] = useState<Array<{ role: "user" | "ally"; content: string; isJson?: boolean }>>([]);
  const [chatResponse, setChatResponse] = useState<{ content: string; isJson: boolean } | null>(null);

  const handleChatSend = async () => {
    const trimmed = chatInput.trim();
    if (!trimmed) return;
    const { getOrCreateSession } = await loadAllySession();
    const session = getOrCreateSession();
    setChatSession(session);
    setChatState({ status: "pending" });
    setChatHistory((prev) => [...prev, { role: "user", content: trimmed }]);
    try {
      let raw: string;
      if (aiProvider === "local") {
        const { localChat } = await loadLocalBridge();
        raw = await localChat(trimmed);
      } else {
        const { allyChat } = await loadAllyBridge();
        raw = await allyChat(session, trimmed, false);
      }
      let content = raw.trim();
      let isJson = false;
      if (content) {
        try {
          const parsed = JSON.parse(content);
          content = JSON.stringify(parsed, null, 2);
          isJson = true;
        } catch {
          isJson = false;
        }
      }
      setChatState({ status: "success", message: `Reply received (${content.length} chars).` });
      setChatResponse({ content, isJson });
      setChatHistory((prev) => [...prev, { role: "ally", content, isJson }]);
      setChatInput("");
    } catch (err) {
      const message = toError(err);
      setChatState({ status: "error", message: "Chat failed.", error: message });
    }
  };

  const handleResetChatSession = async () => {
    const { resetSession } = await loadAllySession();
    resetSession();
    setChatSession(null);
    setChatHistory([]);
    setChatResponse(null);
    setChatState({ status: "idle" });
  };

  return (
    <div className="space-y-3 border-t border-zinc-200 pt-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Chat smoke test</h3>
      {chatSession ? (
        <p className="text-xs text-zinc-500">
          Active session: <span className="font-mono text-zinc-700">{chatSession}</span>
        </p>
      ) : (
        <p className="text-xs text-zinc-500">Session starts when you send your first message.</p>
      )}
      <textarea
        className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-700 shadow-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
        rows={3}
        placeholder="Ask Ally something about your library..."
        value={chatInput}
        onChange={(event) => setChatInput(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn"
          onClick={handleChatSend}
          disabled={chatState.status === "pending" || !chatInput.trim()}
        >
          {chatState.status === "pending" ? "Sending..." : "Send"}
        </button>
        <button type="button" className="btn-ghost" onClick={handleResetChatSession}>
          Reset session
        </button>
        {renderStatusPill(chatState)}
      </div>
      {chatState.message ? (
        <p className="text-xs text-zinc-500">{chatState.message}</p>
      ) : null}
      {chatState.status === "error" && chatState.error ? (
        <details className="rounded-lg border border-rose-100 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          <summary className="cursor-pointer font-semibold">Error details</summary>
          <pre className="mt-2 whitespace-pre-wrap text-rose-700">{chatState.error}</pre>
        </details>
      ) : null}
      {chatResponse ? (
        <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Latest reply</h4>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-sm text-zinc-800">
            {chatResponse.content || "(empty)"}
          </pre>
        </div>
      ) : null}
      {chatHistory.length ? (
        <div className="space-y-1 text-xs text-zinc-600">
          <h4 className="font-semibold uppercase tracking-wide text-zinc-500">History</h4>
          {chatHistory.map((entry, index) => (
            <div key={index} className="rounded border border-zinc-200 bg-white px-2 py-1">
              <span className="font-semibold text-zinc-700">{entry.role === "user" ? "You" : "Ally"}:</span>
              <span className="ml-1 whitespace-pre-wrap font-mono text-zinc-700">
                {entry.content || "(empty)"}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
