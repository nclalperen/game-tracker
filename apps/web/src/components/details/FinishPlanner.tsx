import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatHours, formatMinutes, type PlayPick } from "@tracker/core";
import { useFinishPlan } from "@/ally/FinishPlan";
import { loadPlayLibrary, pickGame, withPlans, type PlayLibrary } from "@/ally/playNext";
import { useAvailableMinutes } from "@/ally/TimePicker";
import { getPlanForIdentity, type PlanRow, type PlanStep } from "@/db";

const PAGE_SIZE = 10;
/** Sent when a game was edited, imported or deleted. */
const LIBRARY_CHANGED = "gt:library-reload";

type Loaded = { identityId: string; library: PlayLibrary; plans: PlanRow[]; now: number };

const hoursOf = (steps: PlanStep[]) => formatHours(steps.reduce((sum, step) => sum + step.minutes, 0) / 60);

const countSittings = (count: number) => `${count} ${count === 1 ? "sitting" : "sittings"}`;

function describePlan(steps: PlanStep[], saved: boolean, minutes: number): string {
  if (!saved) {
    return `${countSittings(steps.length)}, about ${hoursOf(steps)} in all. This counts on sittings of up to ${formatMinutes(minutes)}, the time set on Suggestions.`;
  }
  const open = steps.filter((step) => !step.done);
  const done = `${steps.length - open.length} of ${countSittings(steps.length)} done`;
  return open.length ? `${done}, about ${hoursOf(open)} left.` : `${done}.`;
}

/**
 * The plan for one game, the same one that Suggestions makes and shows. Uses only
 * data saved on this device.
 */
export default function FinishPlanner({
  identityId,
  remainingHours,
}: {
  identityId: string;
  /** Used only when the game's length is not in the library, because it came from RAWG. */
  remainingHours: number | null;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [minutes] = useAvailableMinutes();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [extraPages, setExtraPages] = useState(0);
  const titleRef = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setOpen(false);
    setExtraPages(0);
    const load = () => {
      Promise.all([loadPlayLibrary(), getPlanForIdentity(identityId)])
        .then(([library, plan]) => {
          if (!cancelled) setLoaded({ identityId, library, plans: plan ? [plan] : [], now: Date.now() });
        })
        .catch((error) => console.error("Failed to load the finish plan", error));
    };
    load();
    window.addEventListener(LIBRARY_CHANGED, load);
    return () => {
      cancelled = true;
      window.removeEventListener(LIBRARY_CHANGED, load);
    };
  }, [identityId]);

  const current = loaded?.identityId === identityId ? loaded : null;
  const pick = useMemo<PlayPick | null>(() => {
    if (!current) return null;
    const { library, plans, now } = current;
    const found = pickGame(withPlans(library, plans), identityId, { now, sittingMinutes: minutes });
    const lengthUnknown = found?.signals.some((signal) => signal.reason.kind === "length-unknown");
    return found && lengthUnknown && !plans.length && remainingHours
      ? { ...found, minutesLeft: remainingHours * 60 }
      : found;
  }, [current, identityId, minutes, remainingHours]);
  const changePlans = useCallback(
    (update: (plans: PlanRow[]) => PlanRow[]) =>
      setLoaded((before) =>
        before?.identityId === identityId ? { ...before, plans: update(before.plans) } : before,
      ),
    [identityId],
  );
  const plan = useFinishPlan({
    identityId,
    title: (pick && current?.library.gameById.get(pick.id)?.title) || undefined,
    pick,
    sittingMinutes: minutes,
    plans: current?.plans ?? [],
    onChange: changePlans,
  });

  const { saved, preview } = plan;
  const steps = saved?.steps ?? preview;
  if (!pick || !steps.length) return null;

  const rebuild = async () => {
    setSaving(true);
    await plan.save();
    setSaving(false);
    setOpen(true);
  };
  const remove = async () => {
    if (!(await plan.remove())) return;
    setOpen(false);
    // The button goes away with the plan.
    titleRef.current?.focus();
  };

  // Long plans show ten sittings at a time, always including the next one to play.
  const next = steps.findIndex((step) => !step.done);
  const shownCount = (Math.floor(Math.max(next, 0) / PAGE_SIZE) + 1 + extraPages) * PAGE_SIZE;
  const hiddenCount = Math.max(0, steps.length - shownCount);
  const showSteps = open && saved != null;

  return (
    <section className="details-section">
      <h3 ref={titleRef} tabIndex={-1} className="focus:outline-none">
        Finish planner
      </h3>
      <p>{describePlan(steps, saved != null, minutes)}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-ghost"
          aria-expanded={showSteps}
          disabled={saving}
          onClick={() => (saved ? setOpen(!open) : void rebuild())}
        >
          {showSteps ? "Hide plan" : saved ? "Show plan" : "Build plan"}
        </button>
        {saved && preview.length ? (
          <button type="button" className="btn-ghost" disabled={saving} onClick={() => void rebuild()}>
            Start a new plan
          </button>
        ) : null}
        {saved ? (
          <button type="button" className="btn-ghost" disabled={saving} onClick={() => void remove()}>
            Remove plan
          </button>
        ) : null}
      </div>
      {plan.error ? <p role="alert">{plan.error}</p> : null}
      {showSteps ? (
        <>
          <ol className="mt-3">
            {steps.slice(0, shownCount).map((step, index) => (
              <li key={index}>
                <label className="flex min-h-10 items-center gap-3">
                  <input
                    type="checkbox"
                    className="h-5 w-5"
                    checked={step.done}
                    onChange={() => void plan.toggleStep(index)}
                  />
                  <span className="flex-1">Sitting {index + 1}</span>
                  <span>{formatMinutes(step.minutes)}</span>
                  {step.dateSuggestion ? <span>{new Date(step.dateSuggestion).toLocaleDateString()}</span> : null}
                </label>
              </li>
            ))}
          </ol>
          {hiddenCount ? (
            <button type="button" className="btn-ghost" onClick={() => setExtraPages((pages) => pages + 1)}>
              Show {Math.min(PAGE_SIZE, hiddenCount)} more of {hiddenCount}
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
