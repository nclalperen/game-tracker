/** What became of one game that the source was asked about. */
export type Outcome = "updated" | "unchanged" | "regionChanged" | "unsaved" | "unanswered" | "refused";

/** How many games are in each group. Every game of the run is in exactly one, so together they are the run. */
export type Run = {
  updated: number;
  unchanged: number;
  regionChanged: number;
  unsaved: number;
  /** Asked without an answer, and the run went on. */
  unanswered: number;
  /** The games that ended the run and every game after them. */
  cutOff: number;
  /** The run ended because the source refused the key. */
  refused: boolean;
};

/** `stopped` is the advice for when the source is gone. */
export type RunWords = { what: string; source: string; stopped: string };

export type Progress = (done: number, total: number) => void;

/** After this many games in a row without an answer the source is gone, and asking on would only take time. */
const FAILURES_TO_STOP = 5;

/** Asks about one game after the other, counts what became of each, and stops when asking on is of no use. */
export async function updateEach<Game>(games: Game[], onProgress: Progress, update: (game: Game) => Promise<Outcome>): Promise<Run> {
  const run: Run = { updated: 0, unchanged: 0, regionChanged: 0, unsaved: 0, unanswered: 0, cutOff: 0, refused: false };
  let inARow = 0;
  for (const [index, game] of games.entries()) {
    onProgress(index + 1, games.length);
    const outcome = await update(game);
    const left = games.length - index - 1;
    if (outcome === "refused") return { ...run, cutOff: 1 + left, refused: true };
    run[outcome]++;
    inARow = outcome === "unanswered" ? inARow + 1 : 0;
    if (inARow === FAILURES_TO_STOP && left) return { ...run, unanswered: run.unanswered - inARow, cutOff: inARow + left };
  }
  return run;
}

const gameCount = (count: number) => `${count} ${count === 1 ? "game" : "games"}`;
export const updatedFor = (what: string, count: number) => `Updated ${what} for ${gameCount(count)}.`;

/** One sentence for each group that has games. No sentence is about two groups, so the numbers add up to the run. */
export function updateMessage(run: Run, { what, source, stopped }: RunWords): { text: string; failed: boolean } {
  const checkKey = "Check the key in Keys and data.";
  const answered = run.updated + run.unchanged + run.regionChanged + run.unsaved;
  if (!answered && run.refused) return { text: `${source} refused your key, so the update stopped. ${checkKey}`, failed: true };
  if (!answered && run.unanswered + run.cutOff) return { text: `${source} could not be reached. ${stopped}`, failed: true };

  const notUpdated = (count: number, why: string) =>
    count ? [`${gameCount(count)} ${count === 1 ? "was" : "were"} not updated, because ${why}.`] : [];
  const sentences = [
    run.cutOff ? "Stopped." : "Finished.",
    updatedFor(what, run.updated),
    ...(run.unchanged ? [`Nothing needed updating for ${gameCount(run.unchanged)}.`] : []),
    ...notUpdated(run.regionChanged, "the region was changed meanwhile"),
    ...notUpdated(run.unsaved, "the app could not save the answer"),
    ...notUpdated(run.unanswered, `${source} did not answer`),
    ...notUpdated(run.cutOff, `${source} ${run.refused ? "refused your key" : "stopped answering"}`),
  ];
  if (run.cutOff) sentences.push(run.refused ? checkKey : stopped);
  else if (run.unanswered || run.unsaved) sentences.push("Try again later.");
  return { text: sentences.join(" "), failed: run.cutOff > 0 };
}
