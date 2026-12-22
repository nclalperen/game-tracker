import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  describeLeftOut,
  describePick,
  describeReason,
  hasKnownFacts,
  orderForLead,
  pickAlternatives,
  PLAY_GROUP_LABELS,
  type PlayPick,
  type SignalKey,
} from "@tracker/core";
import GameCover from "@/components/GameCover";
import { AskAssistant } from "@/ally/AskAssistant";
import { FinishPlan, loadPlans, plansToContinue, removePlan, useFinishPlan } from "@/ally/FinishPlan";
import {
  loadPlayLibrary,
  pickGame,
  rankLibrary,
  setGameStatus,
  withPlans,
  type LibraryGame,
  type PlayLibrary,
} from "@/ally/playNext";
import { StartingPoint } from "@/ally/StartingPoint";
import { TimePicker, useAvailableMinutes } from "@/ally/TimePicker";
import { TranscriptPanel } from "@/ally/TranscriptPanel";
import type { PlanRow } from "@/db";
import { isTauri } from "@/desktop/bridge";

const SKIPPED_KEY = "suggest.skipped";

const SIGNAL_QUESTIONS: Record<SignalKey, string> = {
  progress: "Are you in the middle of it?",
  length: "How soon could you finish?",
  critics: "Is it any good?",
  installed: "Can you start right now?",
};

const COVER_COLOURS = ["#3c4a5a", "#6b4a2a", "#4d4636", "#2f4f4a", "#5a3b4c", "#3f3d5c", "#5b4636", "#36503a"];

/** Games put aside with "Not now" stay aside until the app is closed. */
function readSkipped(): string[] {
  try {
    const ids: unknown = JSON.parse(sessionStorage.getItem(SKIPPED_KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function writeSkipped(ids: string[]) {
  try {
    sessionStorage.setItem(SKIPPED_KEY, JSON.stringify(ids));
  } catch {
    // Without storage the choice still holds while the page is open.
  }
}

/** The game's cover when covers are on and reachable, over a plain tile that always works. */
function Cover({ game, showTitle = false }: { game: LibraryGame; showTitle?: boolean }) {
  const colour = COVER_COLOURS[[...game.title].reduce((sum, char) => sum + char.charCodeAt(0), 0) % COVER_COLOURS.length];
  const hasCover =
    localStorage.getItem("covers_enabled") === "1" &&
    navigator.onLine &&
    Boolean(game.identity?.appid || game.identity?.igdbCoverId);
  return (
    <div
      aria-hidden="true"
      className="relative aspect-[2/3] w-full overflow-hidden rounded-lg text-white"
      style={{ background: colour }}
    >
      {hasCover ? (
        <GameCover identity={game.identity} className="!w-full" />
      ) : showTitle ? (
        <span className="absolute inset-x-0 bottom-0 break-words p-4 text-xl font-bold leading-tight">{game.title}</span>
      ) : null}
    </div>
  );
}

function Scoring({ pick }: { pick: PlayPick }) {
  const max = pick.signals.reduce((sum, signal) => sum + signal.max, 0);
  return (
    <div className="flex flex-col gap-3 border-t border-zinc-200 pt-4 text-sm">
      <ul className="flex flex-col gap-3">
        {pick.signals.map((signal) => (
          <li key={signal.key} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 sm:grid-cols-[11fr_14fr_auto]">
            <span className="font-semibold">{SIGNAL_QUESTIONS[signal.key]}</span>
            <span className="order-last col-span-2 text-zinc-600 sm:order-none sm:col-span-1">
              {describeReason(signal.reason)}
            </span>
            <span className="min-w-[4rem] text-right tabular-nums">
              {signal.points} / {signal.max}
            </span>
            <span
              aria-hidden="true"
              className="order-last col-span-2 block h-1 overflow-hidden rounded bg-zinc-200 dark:bg-zinc-700 sm:col-span-3"
            >
              <span
                className="block h-1 rounded bg-emerald-700 dark:bg-emerald-500"
                style={{ width: `${signal.max > 0 ? (100 * signal.points) / signal.max : 0}%` }}
              />
            </span>
          </li>
        ))}
      </ul>
      <p className="text-zinc-600">
        {pick.score} out of {max}. Games are ranked by this total. Ones of unknown length come
        later, and ones we know nothing about come last.
      </p>
    </div>
  );
}

export default function SuggestionsPage() {
  const [stored, setStored] = useState<PlayLibrary | null>(null);
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [minutes, setMinutes] = useAvailableMinutes();
  const [includeFinished, setIncludeFinished] = useState(false);
  const [includeAbandoned, setIncludeAbandoned] = useState(false);
  const [skipped, setSkipped] = useState<string[]>(readSkipped);
  /** The game the person opened or planned; it stays on top until they move on. */
  const [chosenIdentity, setChosenIdentity] = useState<string | null>(null);
  const [scoringOpen, setScoringOpen] = useState(false);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const moveFocus = useRef(false);

  const load = useCallback(async () => {
    try {
      const [games, rows] = await Promise.all([loadPlayLibrary(), loadPlans()]);
      setStored(games);
      setPlans(rows);
      setNow(Date.now());
      setError(null);
    } catch (reason) {
      console.error("Could not read the library", reason);
      setError("Your library couldn't be read. Reload the page to try again.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const library = useMemo(() => stored && withPlans(stored, plans), [stored, plans]);
  const { picks, leftOut } = useMemo(() => {
    if (!library) return { picks: [], leftOut: [] };
    const ranked = rankLibrary(library, {
      now,
      sittingMinutes: minutes,
      includeFinished,
      includeAbandoned,
      skipIds: skipped,
    });
    return { picks: orderForLead(ranked.picks), leftOut: ranked.leftOut };
  }, [library, now, minutes, includeFinished, includeAbandoned, skipped]);

  const chosen = useMemo(() => {
    if (!library || !chosenIdentity) return null;
    return (
      picks.find((pick) => library.gameById.get(pick.id)?.item.identityId === chosenIdentity) ??
      pickGame(library, chosenIdentity, { now, sittingMinutes: minutes })
    );
  }, [library, picks, chosenIdentity, now, minutes]);
  const lead = chosen ?? picks[0] ?? null;
  const game = (lead && library?.gameById.get(lead.id)) || null;
  const alternatives = lead ? pickAlternatives(picks, lead.id) : [];
  const onlyTitles = !chosen && picks.length > 0 && !picks.some(hasKnownFacts);
  const skippedCount = leftOut.filter((entry) => entry.why === "skipped").length;
  const leftOutText = describeLeftOut(leftOut, (id) => library?.gameById.get(id)?.title ?? "Untitled game");
  const shownIdentity = onlyTitles ? null : game?.item.identityId ?? null;
  const changePlans = (update: (rows: PlanRow[]) => PlanRow[]) => {
    // Planning a game is choosing it, so it doesn't make way for another one.
    setChosenIdentity(shownIdentity);
    setPlans(update);
  };
  const plan = useFinishPlan({
    identityId: shownIdentity,
    title: game?.title,
    pick: lead,
    sittingMinutes: minutes,
    plans,
    onChange: changePlans,
  });
  const openPlans = useMemo(() => (library ? plansToContinue(library, plans, now) : []), [library, plans, now]);
  const otherPlans = openPlans.filter(({ row }) => row.identityId !== shownIdentity);

  // The buttons that change the pick can disappear, so the new pick takes the focus.
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    headingRef.current?.focus();
  }, [lead?.id]);

  const show = (id: string) => {
    moveFocus.current = true;
    setChosenIdentity(library?.gameById.get(id)?.item.identityId ?? null);
  };
  const removeOtherPlan = async (row: PlanRow, title: string) => {
    try {
      if (!(await removePlan(row, title))) return;
      changePlans((rows) => rows.filter((other) => other.identityId !== row.identityId));
      setError(null);
      headingRef.current?.focus();
    } catch (reason) {
      console.error("Could not remove the plan", reason);
      setError("The plan couldn't be removed. Try again.");
    }
  };
  const changeSkipped = (ids: string[]) => {
    moveFocus.current = true;
    setSkipped(ids);
    writeSkipped(ids);
    setChosenIdentity(null);
  };
  const changeStatus = async (games: LibraryGame[], status: "Playing" | "Beaten") => {
    try {
      for (const entry of games) await setGameStatus(entry, status);
      if (status === "Beaten") setChosenIdentity(null);
      await load();
    } catch (reason) {
      console.error("Could not change the status", reason);
      setError("That change couldn't be saved. Try again.");
    }
  };

  let content: JSX.Element | null = null;
  if (!library) {
    content = error ? null : <p className="text-sm text-zinc-600">Reading your library...</p>;
  } else if (!library.candidates.length) {
    content = (
      <section className="card flex flex-col items-start gap-3 !p-6">
        <p className="text-lg">Your library is empty. Add some games and this page will suggest one to play.</p>
        <Link to="/" className="btn inline-flex min-h-[44px] items-center !bg-emerald-700 font-semibold hover:!text-white">
          Go to the Library
        </Link>
      </section>
    );
  } else if (!lead || !game) {
    content = (
      <section className="card !p-6">
        <p className="text-lg">
          {skippedCount > 0
            ? "You've put every game aside for now."
            : "There's nothing left to suggest. Every game here is finished, abandoned or on your wishlist."}
        </p>
      </section>
    );
  } else if (onlyTitles) {
    content = (
      <StartingPoint
        picks={picks}
        gameById={library.gameById}
        onStartPlaying={(games) => changeStatus(games, "Playing")}
      />
    );
  } else {
    const isPlaying = game.item.status === "Playing";
    content = (
      <>
        <section aria-label="Top pick" className="card flex flex-col gap-6 !p-6 sm:flex-row">
          <div className="w-28 shrink-0 sm:w-48">
            <Cover game={game} showTitle />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-4">
            <div>
              <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                {PLAY_GROUP_LABELS[lead.group]}
              </p>
              <h2
                ref={headingRef}
                tabIndex={-1}
                className="break-words text-3xl font-bold leading-tight tracking-tight focus:outline-none"
              >
                {game.title}
              </h2>
            </div>
            <p className="max-w-[56ch] text-lg text-zinc-700">{describePick(lead)}</p>
            <div className="flex flex-wrap gap-2">
              {plan.saved || plan.preview.length > 0 ? (
                <button
                  type="button"
                  className={`min-h-[44px] rounded-lg border border-emerald-700 px-4 font-semibold ${
                    plan.saved ? "text-emerald-700 dark:text-emerald-400" : "bg-emerald-700 text-white"
                  }`}
                  disabled={plan.saved != null}
                  onClick={() => void plan.save()}
                >
                  {plan.saved ? "Plan saved" : "Save this plan"}
                </button>
              ) : !isPlaying ? (
                <button
                  type="button"
                  className="btn min-h-[44px] !bg-emerald-700 !px-4 font-semibold"
                  onClick={() => void changeStatus([game], "Playing")}
                >
                  Mark as playing
                </button>
              ) : null}
              <button
                type="button"
                className="min-h-[44px] rounded-lg border border-zinc-300 px-4 font-semibold"
                onClick={() => changeSkipped([...new Set([...skipped, lead.id])])}
              >
                Not now, show another
              </button>
              <button
                type="button"
                aria-expanded={scoringOpen}
                className="min-h-[44px] px-3 font-semibold text-emerald-700 dark:text-emerald-400"
                onClick={() => setScoringOpen((open) => !open)}
              >
                {scoringOpen ? "Hide the scoring" : "Why this one?"}
              </button>
            </div>
            {scoringOpen ? <Scoring pick={lead} /> : null}
          </div>
        </section>

        <div className="grid items-start gap-5 lg:grid-cols-[2fr_3fr]">
          <FinishPlan
            key={game.id}
            plan={plan}
            lengthKnown={!lead.signals.some((signal) => signal.reason.kind === "length-unknown")}
            finished={game.item.status === "Beaten"}
            onFinished={() => void changeStatus([game], "Beaten")}
          />
          {alternatives.length > 0 ? (
            <section aria-label="Other good picks" className="flex min-w-0 flex-col gap-3">
              <h3 className="text-lg font-semibold">Or one of these</h3>
              {alternatives.map((pick) => {
                const other = library.gameById.get(pick.id);
                if (!other) return null;
                return (
                  <button
                    key={pick.id}
                    type="button"
                    className="card flex w-full items-center gap-4 !p-3 text-left hover:!border-emerald-700"
                    onClick={() => show(pick.id)}
                  >
                    <span className="w-12 shrink-0">
                      <Cover game={other} />
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="break-words font-semibold">
                        {other.title}{" "}
                        <span className="text-sm font-medium text-emerald-700 dark:text-emerald-400">
                          {PLAY_GROUP_LABELS[pick.group]}
                        </span>
                      </span>
                      <span className="text-sm text-zinc-600">{describePick(pick)}</span>
                    </span>
                  </button>
                );
              })}
            </section>
          ) : null}
        </div>
      </>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-2xl font-semibold">What should I play next?</h1>
        {lead && !onlyTitles ? <TimePicker minutes={minutes} onChange={setMinutes} /> : null}
      </header>

      {error ? (
        <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">
          {error}
        </p>
      ) : null}
      {otherPlans.length > 0 ? (
        <section aria-label="Saved plans" className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">Your saved plans</h2>
          <ul className="flex flex-wrap gap-2">
            {otherPlans.map(({ row, game: planned }) => (
              <li key={row.identityId} className="card flex min-w-0 items-stretch !p-0 hover:!border-emerald-700">
                <button
                  type="button"
                  className="flex min-h-[44px] min-w-0 flex-wrap items-baseline gap-x-3 px-4 py-2 text-left"
                  onClick={() => show(planned.id)}
                >
                  <span className="min-w-0 break-words font-semibold">{planned.title}</span>
                  <span className="text-sm text-zinc-600">
                    {row.doneCount} of {row.steps.length} {row.steps.length === 1 ? "sitting" : "sittings"} done
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Remove the plan for ${planned.title}`}
                  className="min-h-[44px] shrink-0 border-l border-zinc-200 px-3 text-sm font-semibold text-zinc-600 hover:text-zinc-900"
                  onClick={() => void removeOtherPlan(row, planned.title)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {content}

      {library && library.candidates.length > 0 ? (
        <section
          aria-label="Left out"
          className="flex flex-wrap items-center gap-x-6 gap-y-1 border-t border-zinc-200 pt-3 text-sm text-zinc-600"
        >
          {leftOutText ? <p>{leftOutText}</p> : null}
          <label className="inline-flex min-h-[44px] items-center gap-2">
            <input
              type="checkbox"
              className="h-[18px] w-[18px] accent-emerald-700"
              checked={includeFinished}
              onChange={(event) => setIncludeFinished(event.target.checked)}
            />
            Include finished
          </label>
          <label className="inline-flex min-h-[44px] items-center gap-2">
            <input
              type="checkbox"
              className="h-[18px] w-[18px] accent-emerald-700"
              checked={includeAbandoned}
              onChange={(event) => setIncludeAbandoned(event.target.checked)}
            />
            Include abandoned
          </label>
          {skippedCount > 0 ? (
            <button
              type="button"
              className="min-h-[44px] font-semibold text-emerald-700 dark:text-emerald-400"
              onClick={() => changeSkipped([])}
            >
              Bring back {skippedCount} put aside
            </button>
          ) : null}
        </section>
      ) : null}

      {isTauri && library && library.candidates.length > 0 ? (
        <AskAssistant
          library={library}
          minutes={minutes}
          canShow={(id) => picks.some((pick) => pick.id === id)}
          onShow={show}
        />
      ) : null}
      {import.meta.env.VITE_DEV_INSPECTOR === "1" ? <TranscriptPanel enabled /> : null}
    </div>
  );
}
