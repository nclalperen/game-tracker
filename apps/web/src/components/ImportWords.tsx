import { memo, useId } from "react";
import { NO_CURRENCY, NOT_SURE, USUAL_CURRENCIES, type FileWord, type Status } from "@tracker/core";
import { currencyName, currencyOptions } from "@/utils/currency";

type Option = { value: string; label: string };

const FIELD_LABELS: Record<FileWord["field"], string> = { status: "Status", currencyCode: "Currency" };
const NOT_SURE_OPTION: Option = { value: NOT_SURE, label: "Not sure" };
/** Its own order, not the one of the shelves in the library: the most usual meaning first. */
const STATUS_ORDER: Status[] = ["Backlog", "Playing", "Beaten", "Abandoned", "Wishlist", "Owned"];
const STATUS_OPTIONS: Option[] = [NOT_SURE_OPTION, ...STATUS_ORDER.map((status) => ({ value: status, label: status }))];

let currencies: Option[] | undefined;

/** The usual currencies, and the one the app reads if it is another. Made once, as naming them for every word is slow. */
function optionsFor({ field, reads }: FileWord): Option[] {
  if (field === "status") return STATUS_OPTIONS;
  currencies ??= [
    NOT_SURE_OPTION,
    { value: NO_CURRENCY, label: "No currency" },
    ...currencyOptions().map(({ code, label }) => ({ value: code, label })),
  ];
  if (reads === NOT_SURE || USUAL_CURRENCIES.includes(reads)) return currencies;
  return [...currencies.slice(0, 2), { value: reads, label: currencyName(reads) }, ...currencies.slice(2)];
}

/** The earlier choices that say something else than the app does, and that the menu of the word still offers. */
export function earlierPicks(words: FileWord[], remembered: ReadonlyMap<string, string>): Map<string, string> {
  return new Map(
    words.flatMap((word) => {
      const meaning = remembered.get(word.key);
      const counts = meaning != null && meaning !== word.reads && optionsFor(word).some(({ value }) => value === meaning);
      return counts ? [[word.key, meaning] as const] : [];
    }),
  );
}

/** Each status and currency word of the file with a menu for what it means. */
export default function ImportWords({
  words,
  picks,
  earlier,
  onPick,
  priceCurrency,
  statusFromOtherRow,
  keepsOwn,
}: {
  words: FileWord[];
  /** By the key of the word. The others mean what the app reads. */
  picks: ReadonlyMap<string, string>;
  /** Keys of the words that are set as in an earlier import, and not changed since. */
  earlier: ReadonlySet<string>;
  onPick: (key: string, meaning: string) => void;
  /** What a price without a currency of its own gets. */
  priceCurrency: string | null;
  /** Ids of rows whose new game gets its status from another row. */
  statusFromOtherRow: ReadonlySet<string>;
  /** Whether the import leaves what games in the library say already. */
  keepsOwn: boolean;
}) {
  if (!words.length) return null;
  const rest = words.filter(({ key }) => !earlier.has(key));
  const unknown = rest.filter(({ reads }) => reads === NOT_SURE).length;

  const describeUnsure = ({ field, rowIds, inColumn }: FileWord): string => {
    if (field === "status") {
      const others = rowIds.filter((id) => statusFromOtherRow.has(id)).length;
      if (!others) return "new games get Backlog";
      return others === rowIds.length
        ? "another row gives the status"
        : "new games get Backlog, unless another row gives the status";
    }
    const takenAs = (code: string | null) => (code ? `taken as ${code}` : "kept without a currency");
    const others = rowIds.length > inColumn.size;
    const results = new Set([...inColumn.values(), ...(others ? [priceCurrency] : [])]);
    if (results.size === 1) return takenAs([...results][0]);
    return `taken as the currency column says${others ? `, the others ${takenAs(priceCurrency)}` : ""}`;
  };

  const intro = [
    earlier.size ? `Of the words in your file, ${earlier.size} ${earlier.size === 1 ? "is" : "are"} set as you chose last time.` : "",
    unknown === 1 ? `The app doesn't know 1 ${earlier.size ? "other word" : "word of your file"}. Pick what it means, or leave it at "Not sure".` : "",
    unknown > 1 ? `The app doesn't know ${unknown} ${earlier.size ? "other words" : "words of your file"}. Pick what they mean, or leave them at "Not sure".` : "",
    unknown === rest.length ? "" : earlier.size && !unknown ? "The words the app knows follow, filled in." : unknown ? "The words it knows follow, filled in." : "The status and currency words of your file follow, filled in.",
    keepsOwn ? `Games you already have keep what you have, unless you tick "Use the file's values" below.` : "",
  ];

  return (
    <div className="space-y-2 text-sm">
      <p>{intro.filter(Boolean).join(" ")}</p>
      <ul
        aria-label="Words in the file"
        className="relative max-h-64 overflow-y-auto rounded-md border border-zinc-200"
      >
        {words.map((entry) => {
          const { key, field, word, example, reads, rowIds } = entry;
          const value = picks.get(key) ?? reads;
          const noun = field === "currencyCode" ? "price" : "row";
          const facts = [`${rowIds.length} ${noun}${rowIds.length === 1 ? "" : "s"}`];
          if (earlier.has(key)) facts.push("your earlier choice");
          if (value === NOT_SURE) facts.push(describeUnsure(entry));
          return (
            <WordLine
              key={key}
              wordKey={key}
              name={`${FIELD_LABELS[field]} "${word}"${example ? `, as in "${example}"` : ""}`}
              facts={`${facts.join(", ")}.`}
              options={optionsFor(entry)}
              value={value}
              onPick={onPick}
            />
          );
        })}
      </ul>
    </div>
  );
}

const WordLine = memo(function WordLine({
  wordKey,
  name,
  facts,
  options,
  value,
  onPick,
}: {
  wordKey: string;
  name: string;
  facts: string;
  options: Option[];
  value: string;
  onPick: (key: string, meaning: string) => void;
}) {
  const id = useId();
  return (
    <li className="grid border-t border-zinc-200 first:border-t-0 items-center gap-x-3 gap-y-1 px-3 py-1.5 sm:grid-cols-[minmax(0,1fr)_15rem]">
      <p className="min-w-0 [overflow-wrap:anywhere]">
        <span id={`${id}-name`}>{name}</span>: <span id={`${id}-facts`}>{facts}</span>
      </p>
      {/* The scroll margin keeps the whole focus ring in sight at the edge of the list. */}
      <select
        className="select scroll-my-1.5 !px-2 !py-1"
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-facts`}
        value={value}
        onChange={(event) => onPick(wordKey, event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </li>
  );
});
