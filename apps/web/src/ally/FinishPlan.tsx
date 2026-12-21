import { useCallback, useEffect, useMemo, useState } from "react";
import { formatMinutes, planSessions } from "@tracker/core";
import { getPlanForIdentity, getSetting, savePlan, setSetting, updatePlan, type PlanRow, type PlanStep } from "@/db";

const PACE_KEY = "suggest.sittingsPerWeek";
const DEFAULT_PACE = 3;
const MAX_PACE = 7;
const STEPS_SHOWN = 5;
const DAY_MS = 86_400_000;

function formatDay(iso: string | null | undefined): string {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  const sameYear = date.getFullYear() === today.getFullYear();
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

export type FinishPlanState = ReturnType<typeof useFinishPlan>;

/** The plan for one game: a preview that follows the choices on the page, or the one that was saved. */
export function useFinishPlan(identityId: string | null, minutesLeft: number | null, sittingMinutes: number) {
  const [pace, setPace] = useState(DEFAULT_PACE);
  const [loaded, setLoaded] = useState<{ identityId: string; row: PlanRow | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getSetting<number>(PACE_KEY)
      .then((saved) => {
        if (!cancelled && typeof saved === "number" && saved >= 1 && saved <= MAX_PACE) setPace(Math.round(saved));
      })
      .catch((reason) => console.warn("Could not read the weekly pace", reason));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!identityId) return;
    let cancelled = false;
    setError(null);
    getPlanForIdentity(identityId)
      .then((row) => {
        if (!cancelled) setLoaded({ identityId, row });
      })
      .catch((reason) => {
        console.warn("Could not read the saved plan", reason);
        if (!cancelled) setLoaded({ identityId, row: null });
      });
    return () => {
      cancelled = true;
    };
  }, [identityId]);

  const preview = useMemo<PlanStep[]>(() => {
    if (minutesLeft == null) return [];
    const { steps } = planSessions(minutesLeft / 60, sittingMinutes, { sessionsPerWeek: pace });
    return steps.map((step) => ({ ...step, done: false }));
  }, [minutesLeft, sittingMinutes, pace]);

  // The row belongs to another game until the new one has been read.
  const ready = loaded != null && loaded.identityId === identityId;
  const saved = ready ? loaded.row : null;

  const changePace = useCallback((next: number) => {
    const value = Math.min(MAX_PACE, Math.max(1, next));
    setPace(value);
    setSetting(PACE_KEY, value).catch((reason) => console.warn("Could not save the weekly pace", reason));
  }, []);

  const save = useCallback(async () => {
    if (!identityId || !preview.length) return;
    try {
      const row = await savePlan(identityId, preview);
      setError(null);
      setLoaded({ identityId, row });
    } catch (reason) {
      console.error("Could not save the plan", reason);
      setError("The plan couldn't be saved. Try again.");
    }
  }, [identityId, preview]);

  const toggleStep = useCallback(
    async (index: number) => {
      if (!saved?.id || !identityId) return;
      const steps = saved.steps.map((step, i) => (i === index ? { ...step, done: !step.done } : step));
      const doneCount = steps.filter((step) => step.done).length;
      // Show the tick at once, and take it back only if it can't be saved.
      setLoaded({ identityId, row: { ...saved, steps, doneCount } });
      try {
        await updatePlan(saved.id, steps);
        setError(null);
      } catch (reason) {
        console.error("Could not update the plan", reason);
        setLoaded((current) => (current?.identityId === identityId ? { identityId, row: saved } : current));
        setError("That change couldn't be saved. Try again.");
      }
    },
    [identityId, saved],
  );

  return { ready, saved, preview, pace, changePace, save, toggleStep, error };
}

function previewLine(steps: PlanStep[], pace: number): string {
  if (steps.length === 1) return "You could finish it in one go.";
  const last = steps[steps.length - 1].dateSuggestion;
  const days = last ? (Date.parse(last) - Date.now()) / DAY_MS : 0;
  const months = days > 60 ? `, in about ${Math.round(days / 30)} months` : "";
  return `At ${pace} a week you'd finish around ${formatDay(last)}${months}.`;
}

export function FinishPlan({ plan, onFinished }: { plan: FinishPlanState; onFinished: () => void }) {
  const { saved, preview, pace, changePace, save, toggleStep, error } = plan;
  const steps = saved?.steps ?? preview;
  const firstOpen = steps.findIndex((step) => !step.done);
  const allDone = steps.length > 0 && firstOpen === -1;
  // Whole groups of five, so ticking one off doesn't move the rest. A finished plan keeps
  // its last group on screen, so the last tick can be taken back.
  const current = allDone ? steps.length - 1 : firstOpen;
  const start = saved ? Math.floor(current / STEPS_SHOWN) * STEPS_SHOWN : 0;
  const shown = steps.slice(start, start + STEPS_SHOWN);
  const after = steps.length - start - shown.length;

  let title: string;
  let line: string;
  if (saved) {
    title = `Your plan: ${saved.doneCount} of ${steps.length} ${steps.length === 1 ? "sitting" : "sittings"} done`;
    line = allDone
      ? "That's the whole plan. Did you finish the game?"
      : `The last sitting is planned for ${formatDay(steps[steps.length - 1]?.dateSuggestion) || "later"}.`;
  } else if (!steps.length) {
    title = "No plan yet";
    line = "We need to know how long the game takes. You can add its length in the Library.";
  } else {
    title = steps.length === 1 ? "One sitting to finish" : `${steps.length} sittings to finish`;
    line = previewLine(steps, pace);
  }

  return (
    <section aria-label="Finish plan" className="card flex flex-col gap-3 !p-5">
      <div>
        <h3 className="text-lg font-semibold">{title}</h3>
        <p className="text-sm text-zinc-600">{line}</p>
      </div>

      {shown.length > 0 ? (
        <ol className="flex flex-col" start={start + 1}>
          {shown.map((step, offset) => {
            const index = start + offset;
            const label = `Sitting ${index + 1}`;
            const Row = saved ? "label" : "div";
            return (
              <li key={index} className="border-b border-zinc-100 text-sm">
                <Row className={`flex items-center gap-3 py-2 ${saved ? "min-h-[44px] cursor-pointer" : ""}`}>
                  {saved ? (
                    <input
                      type="checkbox"
                      className="h-[18px] w-[18px] accent-emerald-700"
                      checked={step.done}
                      onChange={() => void toggleStep(index)}
                    />
                  ) : null}
                  <span className={`flex-1 ${step.done ? "text-zinc-500 line-through" : ""}`}>{label}</span>
                  <span className="tabular-nums text-zinc-600">{formatMinutes(step.minutes)}</span>
                  <span className="min-w-[6rem] text-right text-zinc-600">{formatDay(step.dateSuggestion)}</span>
                </Row>
              </li>
            );
          })}
        </ol>
      ) : null}
      {after > 0 ? <p className="text-sm text-zinc-600">Then {after} more like these.</p> : null}

      {!saved && steps.length > 1 ? (
        <div className="flex items-center gap-2 text-sm text-zinc-600">
          <span>Sittings a week</span>
          <button
            type="button"
            aria-label="Fewer sittings a week"
            disabled={pace <= 1}
            onClick={() => changePace(pace - 1)}
            className="h-11 w-11 rounded-lg border border-zinc-300 text-lg disabled:opacity-40"
          >
            −
          </button>
          <span aria-live="polite" className="min-w-[1.5rem] text-center text-base font-semibold">
            {pace}
          </span>
          <button
            type="button"
            aria-label="More sittings a week"
            disabled={pace >= MAX_PACE}
            onClick={() => changePace(pace + 1)}
            className="h-11 w-11 rounded-lg border border-zinc-300 text-lg disabled:opacity-40"
          >
            +
          </button>
        </div>
      ) : null}

      {saved ? (
        <div className="flex flex-wrap gap-2">
          {allDone ? (
            <button type="button" className="btn min-h-[44px] !bg-emerald-700 font-semibold" onClick={onFinished}>
              Mark as finished
            </button>
          ) : null}
          {preview.length > 0 ? (
            <button
              type="button"
              className="min-h-[44px] rounded-lg border border-zinc-300 px-4 text-sm font-semibold"
              onClick={() => void save()}
            >
              Start a new plan from today
            </button>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">
          {error}
        </p>
      ) : null}
    </section>
  );
}
