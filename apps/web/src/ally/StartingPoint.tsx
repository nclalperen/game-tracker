import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { PlayPick, SignalKey } from "@tracker/core";
import type { LibraryGame } from "./playNext";

const TITLES_SHOWN = 6;
const LONGEST_SHOWN = 3;

const MISSING_FACTS: Array<{ key: SignalKey; label: string; known: string[] }> = [
  { key: "length", label: "Game length", known: ["time-left", "past-usual-length"] },
  { key: "critics", label: "Critic score", known: ["critic-score"] },
  { key: "progress", label: "Play history", known: ["last-played", "started"] },
];

type StartingPointProps = {
  picks: PlayPick[];
  gameById: Map<string, LibraryGame>;
  onStartPlaying: (games: LibraryGame[]) => Promise<void>;
};

/** Shown when the library holds only titles, so no game has a reason to come first. */
export function StartingPoint({ picks, gameById, onStartPlaying }: StartingPointProps) {
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(new Set());

  const games = useMemo(
    () => picks.map((pick) => gameById.get(pick.id)).filter((game): game is LibraryGame => game != null),
    [picks, gameById],
  );
  const wanted = query.trim().toLowerCase();
  const matches = games.filter((game) => !chosen.has(game.id) && game.title.toLowerCase().includes(wanted));
  const shown = [...games.filter((game) => chosen.has(game.id)), ...matches.slice(0, TITLES_SHOWN)];
  // With nothing else to go on, the ranking already puts the longest-owned first.
  const longest = games.filter((game) => !Number.isNaN(Date.parse(game.item.acquiredAt ?? ""))).slice(0, LONGEST_SHOWN);

  const toggle = (id: string) =>
    setChosen((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <>
      <p className="max-w-[62ch] text-lg text-zinc-700">
        So far we only have the {games.length === 1 ? "name of your game" : `names of your ${games.length} games`}, so
        there's nothing to rank by yet. Tell us what you're playing now and we can start from there.
      </p>
      <div className="grid gap-5 lg:grid-cols-[3fr_2fr]">
        <section aria-label="Playing now" className="card flex flex-col gap-4 !p-6">
          <h2 className="text-xl font-semibold">Are you in the middle of any of these?</h2>
          <label className="flex flex-col gap-1 text-sm text-zinc-600">
            Search your library
            <input
              type="search"
              className="input min-h-[44px] text-base"
              placeholder="Game title"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {shown.map((game) => {
              const on = chosen.has(game.id);
              return (
                <button
                  key={game.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(game.id)}
                  className={`min-h-[44px] rounded-full border px-4 text-sm font-medium ${
                    on ? "border-emerald-700 bg-emerald-700 text-white" : "border-zinc-300 bg-white"
                  }`}
                >
                  {game.title}
                </button>
              );
            })}
            {!shown.length ? <p className="text-sm text-zinc-600">No game has that in its title.</p> : null}
          </div>
          <button
            type="button"
            className="btn min-h-[44px] self-start !bg-emerald-700 font-semibold disabled:opacity-50"
            disabled={!chosen.size}
            onClick={() => void onStartPlaying(games.filter((game) => chosen.has(game.id)))}
          >
            {chosen.size > 1 ? `Mark ${chosen.size} games as playing` : "Mark as playing"}
          </button>
        </section>

        <section aria-label="Missing facts" className="card flex flex-col gap-4 !p-6">
          <h2 className="text-xl font-semibold">What we're missing</h2>
          <dl className="flex flex-col gap-2 text-sm">
            {MISSING_FACTS.map((fact) => {
              const known = picks.filter((pick) =>
                pick.signals.some((signal) => signal.key === fact.key && fact.known.includes(signal.reason.kind)),
              ).length;
              return (
                <div key={fact.key} className="flex justify-between gap-3">
                  <dt>{fact.label}</dt>
                  <dd className="tabular-nums text-zinc-600">
                    {known} of {picks.length}
                  </dd>
                </div>
              );
            })}
          </dl>
          <Link
            to="/"
            className="mt-auto inline-flex min-h-[44px] items-center self-start rounded-lg border border-zinc-300 px-4 text-sm font-semibold"
          >
            Add details in the Library
          </Link>
        </section>
      </div>

      {longest.length > 0 ? (
        <section aria-label="Owned longest" className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">Until then, the ones you've had longest</h2>
          <ul className="grid gap-3 sm:grid-cols-3">
            {longest.map((game) => (
              <li key={game.id} className="card !p-4">
                <p className="font-semibold">{game.title}</p>
                <p className="text-sm text-zinc-600">
                  Yours since{" "}
                  {new Date(game.item.acquiredAt!).toLocaleDateString(undefined, { month: "long", year: "numeric" })}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
