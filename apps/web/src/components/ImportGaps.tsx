import type { IncomingRow, NotUnderstood } from "@tracker/core";

/** The fields named here, and what the app takes instead. `ImportWords` asks about the others. */
const FIELDS: { [field in NotUnderstood["field"]]?: { label: string; instead: string } } = {
  platform: { label: "Platform", instead: "taken as PC" },
  price: { label: "Price", instead: "new games get no price" },
  playedHours: { label: "Hours played", instead: "new games get no hours" },
  ocScore: { label: "OpenCritic score", instead: "above 100, so new games get no score" },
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

/** The platforms, prices, hours and scores the app did not understand, and what it takes instead. */
export function NotUnderstoodValues({ values: all }: { values: NotUnderstood[] }) {
  const values = all.filter(({ field }) => FIELDS[field]);
  if (!values.length) return null;
  return (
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
  );
}
