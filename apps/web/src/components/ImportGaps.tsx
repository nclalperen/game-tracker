import type { IncomingRow, NotUnderstood } from "@tracker/core";

/** The fields named here, and what the app takes instead. `ImportWords` asks about the words, and `ScoresTooHigh` names the scores. */
const FIELDS: { [field in NotUnderstood["field"]]?: { label: string; instead: string } } = {
  platform: { label: "Platform", instead: "taken as PC" },
  price: { label: "Price", instead: "new games get no price" },
  playedHours: { label: "Hours played", instead: "new games get no hours" },
};

/** The rows of the file that have no title, by what they do hold. */
export function UntitledRows({ rows, isList }: { rows: IncomingRow[]; isList: boolean }) {
  if (!rows.length) return null;
  const describe = (row: IncomingRow) =>
    Object.entries(row)
      .map(([column, value]) => (isList ? value : `${column}: ${value}`))
      .join(", ") || "An empty row";
  return (
    <ul aria-label="Rows without a title" className="max-h-32 list-disc overflow-auto break-words pl-5 text-sm">
      {rows.map((row, index) => (
        <li key={index}>{describe(row)}</li>
      ))}
    </ul>
  );
}

/** The platforms, prices and hours the app did not understand, and what it takes instead. Then the scores it leaves out. */
export function NotUnderstoodValues({ values: all }: { values: NotUnderstood[] }) {
  const values = all.filter(({ field }) => FIELDS[field]);
  return (
    <>
      {values.length ? (
        <div className="text-sm">
          <p>
            {values.length === 1
              ? "1 value in the file was not understood:"
              : `${values.length} values in the file were not understood:`}
          </p>
          <ul aria-label="Values not understood" className="max-h-40 list-disc overflow-auto break-words pl-5">
            {values.map(({ field, value, count }) => (
              <li key={`${field} ${value}`}>
                {FIELDS[field]!.label} "{value}": {count} row{count === 1 ? "" : "s"}, {FIELDS[field]!.instead}.
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <ScoresTooHigh scores={all.filter(({ field }) => field === "ocScore")} />
    </>
  );
}

const EXAMPLES = 3;

/** One line however many there are: a column on another scale would push everything else out of sight. */
function ScoresTooHigh({ scores }: { scores: NotUnderstood[] }) {
  if (!scores.length) return null;
  const examples = scores.slice(0, EXAMPLES).map(({ value }) => `"${value}"`);
  const more = scores.length - examples.length;
  const last = more ? `${more} more` : examples.length > 1 ? examples.pop() : undefined;
  const named = examples.join(", ") + (last ? ` and ${last}` : "");
  const rows = scores.reduce((sum, { count }) => sum + count, 0);
  return (
    <p className="break-words text-sm">
      OpenCritic score above 100 ({named}): {rows === 1 ? "1 row, so the file's score is" : `${rows} rows, so the file's scores are`} left out.
    </p>
  );
}
