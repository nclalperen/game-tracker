/** How a CSV file is read. */
export type Reading = "list" | "table";

const READINGS: Array<{ value: Reading; label: string }> = [
  { value: "table", label: "A table with columns" },
  { value: "list", label: "A list, one game per line" },
];

/** Asks on "Map columns" what the file is. */
export function ReadingChoice({ reading, onRead }: { reading: Reading; onRead: (reading: Reading) => void }) {
  return (
    <fieldset className="space-y-1 text-sm">
      <legend className="mb-1 font-medium text-zinc-700">This file is</legend>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {READINGS.map(({ value, label }) => (
          <label key={value} className="flex items-center gap-2">
            <input type="radio" name="import-reading" checked={reading === value} onChange={() => onRead(value)} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Says in the review how the file was read, and offers the other way. */
export function ReadingNote({
  reading,
  onRead,
  disabled,
}: {
  reading: Reading;
  onRead: (reading: Reading) => void;
  disabled: boolean;
}) {
  const isList = reading === "list";
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <p>{isList ? "Your file was read as a list, one game per line." : "Your file was read as a table with columns."}</p>
      <button
        type="button"
        className="btn-ghost !border-[color:var(--color-border)]"
        onClick={() => onRead(isList ? "table" : "list")}
        disabled={disabled}
      >
        {isList ? "Read it as a table instead" : "Read it as a list instead"}
      </button>
    </div>
  );
}
