import { useId, useState, type FormEvent } from "react";
import type { CoachMode } from "@tracker/core";
import { getSetting, saveTranscript } from "@/db";
import { rankWithAI, type AIRankedResponse } from "./aiClient";
import { buildCandidates } from "./buildCandidates";
import { ChartsBlock } from "./Charts";
import type { PlayLibrary } from "./playNext";
import { getOrCreateSession } from "./session";

const SAVE_TRANSCRIPTS_KEY = "ally.saveTranscripts";

const TOPICS: Array<{ mode: CoachMode; label: string; defaultQuestion: string }> = [
  { mode: "coach", label: "What to play", defaultQuestion: "Recommend what to play next." },
  { mode: "deals", label: "Deals on my wishlist", defaultQuestion: "Which deals on my wishlist are worth it?" },
  { mode: "qa", label: "Anything in my library", defaultQuestion: "What stands out in my library?" },
];

type AskAssistantProps = {
  library: PlayLibrary;
  minutes: number;
  /** Whether a game can be put on top of the page. */
  canShow: (id: string) => boolean;
  onShow: (id: string) => void;
};

async function remember(entry: Parameters<typeof saveTranscript>[0]) {
  try {
    if ((await getSetting<boolean>(SAVE_TRANSCRIPTS_KEY)) !== false) await saveTranscript(entry);
  } catch (error) {
    console.warn("Could not save the transcript", error);
  }
}

/**
 * An optional extra for the desktop app. Nothing is sent until the person asks,
 * and without an assistant the answer is the app's own ranking.
 */
export function AskAssistant({ library, minutes, canShow, onShow }: AskAssistantProps) {
  const [mode, setMode] = useState<CoachMode>("coach");
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [answer, setAnswer] = useState<{ reply: AIRankedResponse; titleById: Map<string, string> } | null>(null);
  const topicId = useId();
  const topic = TOPICS.find((entry) => entry.mode === mode) ?? TOPICS[0];

  const ask = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(false);
    setAnswer(null);
    const query = question.trim() || topic.defaultQuestion;
    const session = getOrCreateSession();
    try {
      const candidates = await buildCandidates(mode, library);
      const reply = await rankWithAI(
        query,
        candidates,
        { mode, allowWeb: false, strictJson: true, timeboxMin: mode === "coach" ? minutes : null },
        session,
      );
      setAnswer({ reply, titleById: new Map(candidates.map((game) => [game.id, game.title] as const)) });
      await remember({
        atISO: new Date().toISOString(),
        session,
        mode,
        allowWeb: false,
        query,
        reply: reply.parsed ?? reply.rawText,
        rawText: reply.rawText,
        warning: reply.warning ?? null,
        parseError: reply.parsed ? null : reply.warning ?? null,
      });
    } catch (error) {
      console.error("Asking the assistant failed", error);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="card !p-0">
      <summary className="min-h-[44px] cursor-pointer px-5 py-3 text-sm font-semibold">
        Ask an AI about your games <span className="font-normal text-zinc-600">(optional)</span>
      </summary>
      <div className="flex flex-col gap-4 px-5 pb-5">
        <p className="max-w-[70ch] text-sm text-zinc-600">
          If you have an AI set up on this computer, it can answer in your own words. The suggestions above don't use it.
        </p>
        <form className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={(event) => void ask(event)}>
          <div className="flex flex-col gap-1 text-sm">
            <label htmlFor={topicId}>About</label>
            <select
              id={topicId}
              className="select min-h-[44px]"
              value={mode}
              onChange={(event) => setMode(event.target.value as CoachMode)}
            >
              {TOPICS.map((entry) => (
                <option key={entry.mode} value={entry.mode}>
                  {entry.label}
                </option>
              ))}
            </select>
          </div>
          <label className="flex flex-1 flex-col gap-1 text-sm">
            Your question
            <input
              type="text"
              className="input min-h-[44px]"
              placeholder={topic.defaultQuestion}
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
            />
          </label>
          <button type="submit" className="btn min-h-[44px] !bg-emerald-700 font-semibold" disabled={busy}>
            {busy ? "Asking..." : "Ask"}
          </button>
        </form>

        <div aria-live="polite" className="flex flex-col gap-3">
          {busy ? <p className="text-sm text-zinc-600">Waiting for an answer. This can take a minute.</p> : null}
          {failed ? <p className="text-sm text-zinc-600">Your library couldn't be read just now. Try again.</p> : null}
          {answer ? (
            <>
              {answer.reply.warning ? <p className="text-sm text-zinc-600">{answer.reply.warning}</p> : null}
              {answer.reply.notes ? <p className="max-w-[70ch] text-sm">{answer.reply.notes}</p> : null}
              {answer.reply.results.length > 0 ? (
                <ol aria-label="Answer" className="flex flex-col">
                  {answer.reply.results.map((result) => {
                    const title = answer.titleById.get(result.id) ?? "Untitled game";
                    return (
                      <li key={result.id} className="flex items-center gap-3 border-b border-zinc-100 py-2 text-sm">
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold">{title}</p>
                          <p className="text-zinc-600">{result.reason}</p>
                        </div>
                        {canShow(result.id) ? (
                          <button
                            type="button"
                            aria-label={`Show ${title}`}
                            className="min-h-[44px] rounded-lg border border-zinc-300 px-4 font-semibold"
                            onClick={() => onShow(result.id)}
                          >
                            Show
                          </button>
                        ) : null}
                      </li>
                    );
                  })}
                </ol>
              ) : null}
              {answer.reply.charts?.length ? <ChartsBlock charts={answer.reply.charts} /> : null}
            </>
          ) : null}
        </div>
      </div>
    </details>
  );
}
