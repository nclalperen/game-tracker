import { useEffect, useState } from "react";
import Modal from "@/components/Modal";

type Question = { title: string; text?: string; action: string; danger?: boolean };
type Asked = Question & { answer: (yes: boolean) => void };

const TOAST_MS = 5000;

let ask: ((question: Asked) => void) | null = null;
let say: ((message: string) => void) | null = null;

/** Asks before something that can't be undone. Use it in place of the browser's confirm(). */
export function confirmAction(question: Question): Promise<boolean> {
  return new Promise((resolve) => {
    if (ask) ask({ ...question, answer: resolve });
    else resolve(false);
  });
}

/** Says briefly that something happened. Use it in place of the browser's alert(). */
export function showToast(message: string) {
  say?.(message);
}

/** Draws the questions and messages. The app shell renders it once. */
export function DialogHost() {
  const [asked, setAsked] = useState<Asked | null>(null);
  const [toast, setToast] = useState("");

  useEffect(() => {
    ask = setAsked;
    say = setToast;
    return () => {
      ask = null;
      say = null;
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const answer = (yes: boolean) => {
    asked?.answer(yes);
    setAsked(null);
  };

  return (
    <>
      <Modal open={asked != null} title={asked?.title ?? ""} onClose={() => answer(false)} size="small">
        {asked?.text ? <p>{asked.text}</p> : null}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={() => answer(false)}>
            Cancel
          </button>
          <button type="button" className={asked?.danger ? "btn btn-danger" : "btn"} onClick={() => answer(true)}>
            {asked?.action}
          </button>
        </div>
      </Modal>
      <div aria-live="polite" aria-atomic="true" className={toast ? "toast" : "sr-only"}>
        {toast}
      </div>
    </>
  );
}
