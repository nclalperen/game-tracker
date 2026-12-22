import { expect, test } from "@playwright/test";
import { updateEach, updateMessage, type Outcome } from "../src/components/settings/updateRun";

/** One letter per game: what the pretended source and the app do with it. */
const FATE: Record<string, Outcome> = { g: "updated", n: "unchanged", d: "regionChanged", s: "unsaved", f: "unanswered", r: "refused" };
const LONGEST = 7;

function* rows(letters: string, row = ""): Generator<string> {
  yield row;
  if (row.length < LONGEST) for (const letter of letters) yield* rows(letters, row + letter);
}

/** What a message has to tell, worked out from the row alone. */
function happened(row: string) {
  const asked = /^.*?(fffff|r)/.exec(row)?.[0] ?? row;
  const count = (letter: string) => asked.split(letter).length - 1;
  const left = row.length - asked.length;
  const refused = asked.endsWith("r");
  const gone = !refused && left > 0;
  const groups = {
    updated: count("g"), nothing: count("n"), region: count("d"), unsaved: count("s"),
    silent: count("f") - (gone ? 5 : 0), gone: gone ? 5 + left : 0, refused: refused ? 1 + left : 0,
  };
  return { asked, refused, stopped: refused || gone, answered: /[gnds]/.test(asked), groups };
}

const COUNT = "(1 game|(?!1 )\\d+ games)";
const not = (why: string) => `(1 game was|(?!1 )\\d+ games were) not updated, because ${why}`;

for (const [source, what, letters, gone] of [
  ["Steam", "prices", "gndsf", "Check your internet connection and try again."],
  ["OpenCritic", "critic scores", "gnsfr", "Check your key and connection."],
] as const) {
  const badKey = "Check the key in Keys and data.";
  const sentences = Object.entries({
    updated: `Updated ${what} for ${COUNT}`,
    nothing: `Nothing needed updating for ${COUNT}`,
    region: not("the region was changed meanwhile"),
    unsaved: not("the app could not save the answer"),
    silent: not(`${source} did not answer`),
    gone: not(`${source} stopped answering`),
    refused: not(`${source} refused your key`),
  }).map(([group, sentence]) => ({ group, pattern: new RegExp(`^${sentence}\\.$`) }));

  /** Reads a message back. Returns what is wrong with it, or null. */
  const untrue = (row: string, text: string, failed: boolean): string | null => {
    const { refused, stopped, answered, groups } = happened(row);
    if (row && !answered) {
      const whole = refused ? `${source} refused your key, so the update stopped. ${badKey}` : `${source} could not be reached. ${gone}`;
      return failed && text === whole ? null : "no answer came";
    }
    const [opening, ...rest] = text.split(/(?<=\.) /);
    const told: [string, number][] = [];
    for (;;) {
      const sentence = sentences.find(({ pattern }) => pattern.test(rest[0] ?? ""));
      if (!sentence) break;
      told.push([sentence.group, parseInt(sentence.pattern.exec(rest.shift()!)![1])]);
    }
    if (told.reduce((sum, [, count]) => sum + count, 0) !== row.length) return "the numbers don't add up to the games";
    const expected = Object.entries(groups).filter(([group, count]) => count || group === "updated");
    if (JSON.stringify(told) !== JSON.stringify(expected)) return "a sentence or its number";
    const advice = refused ? badKey : stopped ? gone : groups.silent || groups.unsaved ? "Try again later." : "";
    if (rest.join(" ") !== advice) return "the advice";
    return opening === (stopped ? "Stopped." : "Finished.") && failed === stopped ? null : "stopped or finished";
  };

  test(`the message about ${what} is true for every row of up to ${LONGEST} games`, async () => {
    const faults: string[] = [];
    let seen = 0;
    for (const row of rows(letters)) {
      let asked = "";
      const progress: string[] = [];
      const run = await updateEach([...row], (done, total) => progress.push(`${done} of ${total}`), async (letter) => {
        asked += letter;
        return FATE[letter];
      });
      const { text, failed } = updateMessage(run, { what, source, stopped: gone });
      const toAsk = happened(row).asked;
      const steps = Array.from(toAsk, (_, index) => `${index + 1} of ${row.length}`);
      const fault = asked !== toAsk ? "asked too many or too few" : `${progress}` !== `${steps}` ? "progress" : untrue(row, text, failed);
      if (fault) faults.push(`${row}: ${fault}: ${text}`);
      seen++;
    }
    expect(faults.slice(0, 5), `${faults.length} of ${seen} messages are wrong`).toEqual([]);
    expect(seen).toBe((letters.length ** (LONGEST + 1) - 1) / (letters.length - 1));
  });
}
