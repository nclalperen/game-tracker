import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { describeMoreSittings, formatMinutes, MARATHON_MINUTES, planSessions, type PlayPick } from "@tracker/core";
import { db, getSetting, savePlan, setSetting, updatePlan, type PlanRow, type PlanStep } from "@/db";
import { rankLibrary, type LibraryGame, type PlayLibrary } from "@/ally/playNext";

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

const openMinutes = (row: PlanRow) => row.steps.reduce((sum, step) => (step.done ? sum : sum + step.minutes), 0);

/** Every saved plan. Without them the page still suggests games. */
export async function loadPlans(): Promise<PlanRow[]> {
  try {
    return await db.plans.toArray();
  } catch (reason) {
    console.warn("Could not read the saved plans", reason);
    return [];
  }
}

/** Plans with a sitting still to do, the one used last first. Finished and abandoned games don't need theirs. */
export function plansToContinue(
  library: PlayLibrary,
  plans: PlanRow[],
  now: number,
): Array<{ row: PlanRow; game: LibraryGame }> {
  const open = plans
    .filter((row) => row.steps.some((step) => !step.done))
    .sort((a, b) => b.updatedAtISO.localeCompare(a.updatedAtISO));
  if (!open.length) return [];

  const gameByIdentity = new Map([...library.gameById.values()].map((game) => [game.item.identityId, game] as const));
  // The ranking decides what counts as finished when a game has several copies.
  const planned = new Set(open.map((row) => row.identityId));
  const candidates = library.candidates.filter(({ id }) => planned.has(library.gameById.get(id)?.item.identityId ?? ""));
  const over = new Set(
    rankLibrary({ ...library, candidates }, { now })
      .leftOut.filter(({ why }) => why === "finished" || why === "abandoned")
      .map(({ id }) => library.gameById.get(id)?.item.identityId),
  );
  return open.flatMap((row) => {
    const game = gameByIdentity.get(row.identityId);
    return game && !over.has(row.identityId) ? [{ row, game }] : [];
  });
}

/** Deletes a saved plan, asking first when that loses ticked sittings. False when the person kept it. */
export async function removePlan(row: PlanRow, title = "this game"): Promise<boolean> {
  if (row.doneCount > 0 && !confirm(`Remove the plan for ${title}? The sittings you ticked off go with it.`)) {
    return false;
  }
  await db.plans.where("identityId").equals(row.identityId).delete();
  return true;
}

type FinishPlanOptions = {
  identityId: string | null;
  title?: string;
  pick: PlayPick | null;
  sittingMinutes: number;
  plans: PlanRow[];
  onChange: (update: (plans: PlanRow[]) => PlanRow[]) => void;
};

/** The plan for one game: a preview that follows the choices on the page, or the one that was saved. */
export function useFinishPlan({ identityId, title, pick, sittingMinutes, plans, onChange }: FinishPlanOptions) {
  const [pace, setPace] = useState(DEFAULT_PACE);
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

  useEffect(() => setError(null), [identityId]);

  const saved = (identityId && plans.find((row) => row.identityId === identityId)) || null;
  // Without a usable game length, what is still open in the saved plan is the best estimate.
  const minutesLeft = pick?.minutesLeft ?? (saved ? openMinutes(saved) : null);
  const replay = pick?.group === "play-again";

  const preview = useMemo<PlanStep[]>(() => {
    if (minutesLeft == null) return [];
    const { steps } = planSessions(minutesLeft / 60, sittingMinutes, { sessionsPerWeek: pace });
    return steps.map((step) => ({ ...step, done: false }));
  }, [minutesLeft, sittingMinutes, pace]);

  const putRow = useCallback(
    (row: PlanRow) => onChange((rows) => [...rows.filter((other) => other.identityId !== row.identityId), row]),
    [onChange],
  );

  const changePace = useCallback((next: number) => {
    const value = Math.min(MAX_PACE, Math.max(1, next));
    setPace(value);
    setSetting(PACE_KEY, value).catch((reason) => console.warn("Could not save the weekly pace", reason));
  }, []);

  const save = useCallback(async () => {
    if (!identityId || !preview.length) return;
    // Sittings already ticked stay in a new plan, unless they belong to an earlier playthrough.
    const done = saved?.steps.filter((step) => step.done) ?? [];
    const keep = replay && done.length === saved?.steps.length ? [] : done;
    try {
      putRow(await savePlan(identityId, [...keep, ...preview]));
      setError(null);
    } catch (reason) {
      console.error("Could not save the plan", reason);
      setError("The plan couldn't be saved. Try again.");
    }
  }, [identityId, preview, saved, replay, putRow]);

  const toggleStep = useCallback(
    async (index: number) => {
      if (!saved?.id || !identityId) return;
      const steps = saved.steps.map((step, i) => (i === index ? { ...step, done: !step.done } : step));
      const doneCount = steps.filter((step) => step.done).length;
      // Show the tick at once, and take it back only if it can't be saved.
      putRow({ ...saved, steps, doneCount, updatedAtISO: new Date().toISOString() });
      try {
        await updatePlan(saved.id, steps);
        setError(null);
      } catch (reason) {
        console.error("Could not update the plan", reason);
        putRow(saved);
        setError("That change couldn't be saved. Try again.");
      }
    },
    [identityId, saved, putRow],
  );

  /** True once the plan is gone. */
  const remove = useCallback(async (): Promise<boolean> => {
    if (!saved) return false;
    try {
      if (!(await removePlan(saved, title))) return false;
      onChange((rows) => rows.filter((row) => row.identityId !== saved.identityId));
      setError(null);
      return true;
    } catch (reason) {
      console.error("Could not remove the plan", reason);
      setError("The plan couldn't be removed. Try again.");
      return false;
    }
  }, [saved, title, onChange]);

  return { saved, preview, pace, changePace, save, toggleStep, remove, error };
}

function previewLine(steps: PlanStep[], pace: number): string {
  if (steps.length === 1) return "You could finish it in one go.";
  const last = steps[steps.length - 1].dateSuggestion;
  const days = last ? (Date.parse(last) - Date.now()) / DAY_MS : 0;
  const months = days > 60 ? `, in about ${Math.round(days / 30)} months` : "";
  return `At ${pace} a week you'd finish around ${formatDay(last)}${months}.`;
}

type FinishPlanProps = {
  plan: FinishPlanState;
  /** Whether the game's usual length is known, to explain a missing plan. */
  lengthKnown: boolean;
  /** Whether the game is already marked as finished. */
  finished: boolean;
  onFinished: () => void;
};

export function FinishPlan({ plan, lengthKnown, finished, onFinished }: FinishPlanProps) {
  const { saved, preview, pace, changePace, save, toggleStep, remove, error } = plan;
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const steps = saved?.steps ?? preview;
  const firstOpen = steps.findIndex((step) => !step.done);
  const allDone = steps.length > 0 && firstOpen === -1;
  // Whole groups of five, so ticking one off doesn't move the rest. A finished plan keeps
  // its last group on screen, so the last tick can be taken back.
  const current = allDone ? steps.length - 1 : firstOpen;
  const start = saved ? Math.floor(current / STEPS_SHOWN) * STEPS_SHOWN : 0;
  const shown = steps.slice(start, start + STEPS_SHOWN);
  const more = describeMoreSittings(steps.slice(start + shown.length).map((step) => step.minutes));
  const tooLong =
    saved != null && preview.length > 0 && steps.some((step) => !step.done && step.minutes > MARATHON_MINUTES);

  let title: string;
  let line: string;
  if (saved) {
    title = `Your plan: ${saved.doneCount} of ${steps.length} ${steps.length === 1 ? "sitting" : "sittings"} done`;
    line = allDone
      ? finished
        ? "That's the whole plan, and you've finished the game."
        : "That's the whole plan. Did you finish the game?"
      : `The last sitting is planned for ${formatDay(steps[steps.length - 1]?.dateSuggestion) || "later"}.`;
  } else if (!steps.length) {
    title = "No plan yet";
    line = lengthKnown
      ? "You've already played longer than it usually takes, so we can't tell how much is left."
      : "We don't know how long this game takes, so we can't plan it. You can add its length in the Library.";
  } else {
    title = steps.length === 1 ? "One sitting to finish" : `${steps.length} sittings to finish`;
    line = previewLine(steps, pace);
  }

  return (
    <section aria-label="Finish plan" className="card flex flex-col gap-3 !p-5">
      <div>
        <h3 ref={titleRef} tabIndex={-1} className="text-lg font-semibold focus:outline-none">
          {title}
        </h3>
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
      {more ? <p className="text-sm text-zinc-600">{more}</p> : null}
      {tooLong ? (
        <p className="text-sm">
          Some sittings here are longer than three and a half hours. A new plan would have sittings of up to{" "}
          {formatMinutes(Math.max(...preview.map((step) => step.minutes)))}. This one stays as it is until you start a
          new one.
        </p>
      ) : null}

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
          {allDone && !finished ? (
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
          <button
            type="button"
            className="min-h-[44px] rounded-lg px-4 text-sm font-semibold text-zinc-600 hover:text-zinc-900"
            onClick={async () => {
              // The button goes away with the plan.
              if (await remove()) titleRef.current?.focus();
            }}
          >
            Remove plan
          </button>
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
