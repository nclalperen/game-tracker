import { useEffect, useState } from "react";
import { clearTranscripts, getSetting, setSetting } from "@/db";
import { isTauri } from "@/desktop/bridge";
import Automation from "./ai/Automation";
import ChatTest from "./ai/ChatTest";
import KnowledgeBase from "./ai/KnowledgeBase";
import LocalModelTests from "./ai/LocalModelTests";
import { IDLE, loadAllyBridge, loadLocalBridge, renderStatusPill, toError, type AIProvider, type StepState } from "./ai/shared";
import { SettingsCard } from "./ui";

type LocalDetect = import("@/desktop/localLlmBridge").LocalDetect;

const SAVE_TRANSCRIPTS_KEY = "ally.saveTranscripts";

export default function AiSection() {
  if (!isTauri) {
    return (
      <SettingsCard
        title="AI"
        description="Suggestions from a local model or Ally, daily digests and automations need the desktop app."
      />
    );
  }
  return <DesktopAiSection />;
}

function DesktopAiSection() {
  const [aiProvider, setProviderState] = useState<AIProvider>("local");

  useEffect(() => {
    void getSetting<AIProvider>("ai.provider").then((stored) => {
      if (stored === "local" || stored === "ally") setProviderState(stored);
    });
  }, []);

  const setAiProvider = (next: AIProvider) => {
    setProviderState(next);
    void setSetting("ai.provider", next);
  };

  return (
    <>
      <ProviderCard aiProvider={aiProvider} setAiProvider={setAiProvider} />
      <SettingsCard title="Digest and automations">
        <Automation />
      </SettingsCard>
      <SettingsCard title="Set up and test">
        {aiProvider === "local" ? <LocalModelTests /> : null}
        <KnowledgeBase aiProvider={aiProvider} />
        <ChatTest aiProvider={aiProvider} />
      </SettingsCard>
    </>
  );
}

function ProviderCard({
  aiProvider,
  setAiProvider,
}: {
  aiProvider: AIProvider;
  setAiProvider: (provider: AIProvider) => void;
}) {
  const [allyState, setAllyState] = useState<StepState>(IDLE);
  const [allyDataDir, setAllyDataDir] = useState<string | null>(null);
  const [localInfo, setLocalInfo] = useState<LocalDetect | null>(null);
  const [saveTranscripts, setSaveTranscripts] = useState(true);
  const [clearingTranscripts, setClearingTranscripts] = useState(false);

  useEffect(() => {
    void getSetting<boolean>(SAVE_TRANSCRIPTS_KEY).then((stored) => setSaveTranscripts(stored !== false));
    loadAllyBridge()
      .then(({ allyGetDataDir }) => allyGetDataDir())
      .then(setAllyDataDir, () => setAllyDataDir("Unavailable"));
  }, []);

  useEffect(() => {
    setLocalInfo(null);
    if (aiProvider !== "local") return;
    let cancelled = false;
    loadLocalBridge()
      .then(({ localDetect }) => localDetect())
      .then(
        (info) => !cancelled && setLocalInfo(info),
        (err) => console.warn("Failed to look for local models:", err),
      );
    return () => {
      cancelled = true;
    };
  }, [aiProvider]);

  return (
    <SettingsCard title="AI">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="btn"
          onClick={async () => {
            try {
              setAllyState({ status: "pending" });
              const { allyVersion } = await loadAllyBridge();
              const v = await allyVersion();
              setAllyState({ status: "success", message: v || "ally" });
            } catch (err) {
              const message = toError(err);
              setAllyState({ status: "error", message: "Test failed.", error: message });
            }
          }}
          disabled={allyState.status === "pending"}
        >
          {allyState.status === "pending" ? "Testing..." : "Test Ally"}
        </button>
        {renderStatusPill(allyState)}
        {allyState.message ? (
          <span className="text-sm text-zinc-600">{allyState.message}</span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm text-zinc-700">Provider</label>
        <label className="inline-flex items-center gap-2 text-sm">
          <input type="radio" name="ai_provider" checked={aiProvider === 'local'} onChange={() => setAiProvider('local')} />
          <span>Local (llama.cpp)</span>
        </label>
        <label className="inline-flex items-center gap-2 text-sm">
          <input type="radio" name="ai_provider" checked={aiProvider === 'ally'} onChange={() => setAiProvider('ally')} />
          <span>Ally (Python)</span>
        </label>
      </div>
      {aiProvider === "local" ? (
        <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600">
          <p className="font-semibold text-zinc-700">Local models</p>
          {localInfo ? (
            <div className="mt-1 space-y-1">
              <p>
                Chat model: <span className="font-mono text-zinc-800">{localInfo.chat_path}</span>{" "}
                {localInfo.chat_exists ? (
                  <span className="text-emerald-600">(found)</span>
                ) : (
                  <span className="text-rose-600">(missing)</span>
                )}
              </p>
              <p>
                Embed model: <span className="font-mono text-zinc-800">{localInfo.embed_path}</span>{" "}
                {localInfo.embed_exists ? (
                  <span className="text-emerald-600">(found)</span>
                ) : (
                  <span className="text-rose-600">(missing)</span>
                )}
              </p>
              {localInfo.found?.length ? (
                <details className="text-[11px] text-zinc-500">
                  <summary className="cursor-pointer">All .gguf files</summary>
                  <ul className="mt-1 space-y-0.5">
                    {localInfo.found.map((entry) => (
                      <li key={entry} className="font-mono text-[11px] text-zinc-600">
                        {entry}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          ) : (
            <p className="mt-1">Searching for models...</p>
          )}
        </div>
      ) : null}
      {allyState.status === "error" && allyState.error ? (
        <details className="rounded-lg border border-rose-100 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          <summary className="cursor-pointer font-semibold">Error details</summary>
          <pre className="mt-2 whitespace-pre-wrap text-rose-700">{allyState.error}</pre>
        </details>
      ) : null}

    <div className="text-xs text-zinc-500">
      <div>
        Data directory: {allyDataDir ? (
          <span className="font-mono text-zinc-700">{allyDataDir}</span>
        ) : (
          "Resolving..."
        )}
      </div>
    </div>
      <div className="flex flex-wrap items-center gap-3 text-sm text-zinc-700">
        <label className="inline-flex items-center gap-2">
          <input
            type="checkbox"
            checked={saveTranscripts}
            onChange={(event) => {
              const value = event.target.checked;
              setSaveTranscripts(value);
              void setSetting(SAVE_TRANSCRIPTS_KEY, value);
              window.dispatchEvent(new CustomEvent("ally:transcripts-toggle", { detail: value }));
            }}
          />
          <span>Save transcripts locally (Dexie only, never leaves this device).</span>
        </label>
        <button
          type="button"
          className="btn-ghost"
          onClick={async () => {
            setClearingTranscripts(true);
            try {
              await clearTranscripts();
            } catch (err) {
              console.warn("Failed to clear transcripts:", err);
            } finally {
              setClearingTranscripts(false);
            }
          }}
          disabled={clearingTranscripts}
        >
          {clearingTranscripts ? "Clearing..." : "Clear transcripts"}
        </button>
      </div>
    </SettingsCard>
  );
}
