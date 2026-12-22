import type { IncomingRow, NotUnderstood } from "@tracker/core";

const FIELD_LABELS: Record<NotUnderstood["field"], string> = {
  status: "Status",
  platform: "Platform",
  price: "Price",
  currencyCode: "Currency",
  playedHours: "Hours played",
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

/** The values the app did not understand, and what it takes instead. */
export function NotUnderstoodValues({
  values,
  priceCurrency,
}: {
  values: NotUnderstood[];
  /** What a price without a currency of its own gets. */
  priceCurrency: string | null;
}) {
  if (!values.length) return null;
  const instead: Record<NotUnderstood["field"], string> = {
    status: "new games get Backlog",
    platform: "taken as PC",
    price: "new games get no price",
    currencyCode: priceCurrency ? `taken as ${priceCurrency}` : "kept without a currency",
    playedHours: "new games get no hours",
  };
  return (
    <div className="text-sm">
      <p>
        {values.length === 1
          ? "1 value in the file was not understood:"
          : `${values.length} values in the file were not understood:`}
      </p>
      <ul aria-label="Values not understood" className="max-h-40 list-disc overflow-auto break-words pl-5">
        {values.map(({ field, value, count, example }) => {
          const noun = field === "currencyCode" ? "price" : "row";
          return (
            <li key={`${field} ${value}`}>
              {FIELD_LABELS[field]} "{value}"{example ? `, as in "${example}"` : ""}: {count} {noun}
              {count === 1 ? "" : "s"}, {instead[field]}.
            </li>
          );
        })}
      </ul>
    </div>
  );
}
