import { useEffect, useMemo, useState } from "react";
import { modalSessionMinutes, planSessions } from "@tracker/core";
import { getPlanForIdentity, recentSessions, savePlan, updatePlan, type PlanRow, type PlanStep } from "@/db";

const PAGE_SIZE = 10;

type Loaded = { identityId: string; plan: PlanRow | null; usualMinutes: number };

function describePlan(steps: PlanStep[], usualMinutes: number): string {
  const hours = Math.round(steps.reduce((sum, step) => sum + step.minutes, 0) / 6) / 10;
  const total = `${steps.length} ${steps.length === 1 ? "session" : "sessions"}, about ${hours} h in all.`;
  return usualMinutes > 0
    ? `${total} You usually play for ${usualMinutes} minutes.`
    : `${total} You have no recorded sessions yet, so this counts on 60 minutes at a time.`;
}

/** Splits what is left of a game into sessions. Uses only data saved on this device. */
export default function FinishPlanner({
  identityId,
  remainingHours,
}: {
  identityId: string;
  remainingHours: number | null;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [extraPages, setExtraPages] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setOpen(false);
    setFailed(false);
    setExtraPages(0);
    Promise.all([getPlanForIdentity(identityId), recentSessions(PAGE_SIZE)])
      .then(([plan, sessions]) => {
        if (!cancelled) setLoaded({ identityId, plan: plan ?? null, usualMinutes: modalSessionMinutes(sessions) });
      })
      .catch((error) => console.error("Failed to load the finish plan", error));
    return () => {
      cancelled = true;
    };
  }, [identityId]);

  const current = loaded?.identityId === identityId ? loaded : null;
  const plan = current?.plan ?? null;
  const usualMinutes = current?.usualMinutes ?? 0;
  const suggested = useMemo<PlanStep[]>(
    () =>
      remainingHours
        ? planSessions(remainingHours, usualMinutes).steps.map((step) => ({
            minutes: step.minutes,
            done: false,
            dateSuggestion: step.dateSuggestion ?? null,
          }))
        : [],
    [remainingHours, usualMinutes],
  );
  const steps = plan?.steps ?? suggested;
  if (!current || !steps.length) return null;

  const rebuild = async () => {
    setSaving(true);
    setFailed(false);
    try {
      await savePlan(identityId, suggested);
      const saved = await getPlanForIdentity(identityId);
      setLoaded({ ...current, plan: saved ?? null });
      setOpen(true);
    } catch (error) {
      console.error("Failed to save the finish plan", error);
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  /** Ticks at once and takes the tick back if it could not be saved. */
  const toggle = async (index: number) => {
    if (plan?.id == null) return;
    const changed = plan.steps.map((step, at) => (at === index ? { ...step, done: !step.done } : step));
    setFailed(false);
    setLoaded({ ...current, plan: { ...plan, steps: changed } });
    try {
      await updatePlan(plan.id, changed);
    } catch (error) {
      console.error("Failed to save the finish plan", error);
      setLoaded(current);
      setFailed(true);
    }
  };

  const doneCount = steps.filter((step) => step.done).length;
  // Long plans show ten sessions at a time, always including the next one to play.
  const next = steps.findIndex((step) => !step.done);
  const shownCount = (Math.floor(Math.max(next, 0) / PAGE_SIZE) + 1 + extraPages) * PAGE_SIZE;
  const hiddenCount = Math.max(0, steps.length - shownCount);

  return (
    <section className="details-section">
      <h3>Finish planner</h3>
      <p>{describePlan(steps, usualMinutes)}</p>
      {plan ? (
        <p>
          {doneCount} of {steps.length} sessions done
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-ghost"
          aria-expanded={open}
          disabled={saving}
          onClick={() => (open ? setOpen(false) : plan ? setOpen(true) : void rebuild())}
        >
          {open ? "Hide plan" : plan ? "Show plan" : "Build plan"}
        </button>
        {plan && suggested.length ? (
          <button type="button" className="btn-ghost" disabled={saving} onClick={() => void rebuild()}>
            Start a new plan
          </button>
        ) : null}
      </div>
      {failed ? <p role="alert">The plan could not be saved. Try again.</p> : null}
      {open ? (
        <>
          <ol className="mt-3">
            {steps.slice(0, shownCount).map((step, index) => (
              <li key={index}>
                <label className="flex min-h-10 items-center gap-3">
                  <input
                    type="checkbox"
                    className="h-5 w-5"
                    checked={Boolean(step.done)}
                    onChange={() => void toggle(index)}
                  />
                  <span className="flex-1">Session {index + 1}</span>
                  <span>{step.minutes} min</span>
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
