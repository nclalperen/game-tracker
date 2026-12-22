import { useState, type FormEvent } from "react";
import { allyChat } from "@/desktop/allyBridge";
import { StatusLine, useTask } from "../ui";

/** One question, one answer, to see whether the AI works. */
export default function AskBox() {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const { status, busy, run } = useTask();

  const ask = (event: FormEvent) => {
    event.preventDefault();
    if (!question.trim() || busy) return;
    setAnswer(null);
    void run("Waiting for an answer...", async () => {
      const reply = (await allyChat("settings", question.trim())).trim();
      if (!reply) throw new Error("The AI sent an empty answer. Try asking again.");
      setAnswer(reply);
      return null;
    });
  };

  return (
    <form className="space-y-3 border-t border-zinc-200 pt-4" onSubmit={ask}>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 basis-64 flex-col gap-1 text-sm font-medium">
          Try a question
          <input
            className="input font-normal"
            placeholder="What should I play tonight?"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
          />
        </label>
        <button type="submit" className="btn disabled:opacity-50" disabled={busy || !question.trim()}>
          Ask
        </button>
      </div>
      <StatusLine status={status} />
      {answer ? <p className="max-h-64 overflow-auto whitespace-pre-wrap text-sm">{answer}</p> : null}
    </form>
  );
}
