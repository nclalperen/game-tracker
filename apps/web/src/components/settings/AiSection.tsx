import { useEffect, useState } from "react";
import { clearTranscripts, getAutomationSettings, getSetting, saveAutomationSettings, setSetting } from "@/db";
import { ollamaStatus, type OllamaStatus } from "@/desktop/allyBridge";
import { isTauri } from "@/desktop/bridge";
import AskBox from "./ai/AskBox";
import Automation from "./ai/Automation";
import { CheckRow, SettingRow, SettingsCard, StatusLine, useTask, type Status } from "./ui";

const SAVE_TRANSCRIPTS_KEY = "ally.saveTranscripts";
const LIBRARY_COPY = "my_library";

export default function AiSection() {
  if (!isTauri) {
    return <SettingsCard title="AI" description="AI suggestions and the daily digest need the desktop app." />;
  }
  return (
    <>
      <OllamaCard />
      <SettingsCard title="Digest and schedule">
        <Automation />
      </SettingsCard>
    </>
  );
}

function describeOllama({ running, model }: OllamaStatus): Status {
  if (!running) {
    return { tone: "busy", text: "AI answers need Ollama, a free program from ollama.com. It is not running on this computer." };
  }
  if (!model) {
    return { tone: "busy", text: 'Ollama is running but has no chat model yet. Run "ollama pull llama3.1" once, then check again.' };
  }
  return { tone: "ok", text: `Ollama is running. ${model} answers your questions on this computer.` };
}

function OllamaCard() {
  const [ollama, setOllama] = useState<Status | null>(null);
  const [copiedAt, setCopiedAt] = useState<string | null>(null);
  const [saveTranscripts, setSaveTranscripts] = useState(true);
  const { status, busy, run } = useTask();

  const check = async () => {
    setOllama({ tone: "busy", text: "Looking for Ollama..." });
    try {
      setOllama(describeOllama(await ollamaStatus()));
    } catch (error) {
      console.error("Could not check Ollama", error);
      setOllama({ tone: "error", text: "The app could not check for Ollama." });
    }
  };

  useEffect(() => {
    void check();
    void getAutomationSettings().then(({ lastExportISO }) => setCopiedAt(lastExportISO));
    void getSetting<boolean>(SAVE_TRANSCRIPTS_KEY).then((stored) => setSaveTranscripts(stored !== false));
  }, []);

  const updateCopy = () =>
    run("Updating...", async () => {
      const { exportAll } = await import("@/ally/export");
      await exportAll(LIBRARY_COPY);
      const { lastExportISO } = await saveAutomationSettings({ lastExportISO: new Date().toISOString() });
      setCopiedAt(lastExportISO);
      return "The AI now knows your current library.";
    });

  const deleteTranscripts = () =>
    run("Deleting...", async () => {
      await clearTranscripts();
      return "Your saved conversations were deleted.";
    });

  return (
    <SettingsCard title="AI">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <StatusLine status={ollama} />
        </div>
        <button type="button" className="btn-ghost" onClick={check}>
          Check again
        </button>
      </div>
      <SettingRow
        title="What the AI knows"
        description={`It answers from a copy of your library. ${
          copiedAt ? `Last updated ${new Date(copiedAt).toLocaleString()}.` : "No copy has been made yet."
        }`}
      >
        <button type="button" className="btn-ghost" disabled={busy} onClick={updateCopy}>
          Update now
        </button>
      </SettingRow>
      <SettingRow title="Saved conversations" description="Deleting can't be undone.">
        <button type="button" className="btn-ghost" disabled={busy} onClick={deleteTranscripts}>
          Delete conversations
        </button>
      </SettingRow>
      <CheckRow
        label="Save my conversations"
        description="They stay on this device."
        checked={saveTranscripts}
        onChange={(checked) => {
          setSaveTranscripts(checked);
          void setSetting(SAVE_TRANSCRIPTS_KEY, checked);
          window.dispatchEvent(new CustomEvent("ally:transcripts-toggle", { detail: checked }));
        }}
      />
      <StatusLine status={status} />
      <AskBox />
    </SettingsCard>
  );
}
