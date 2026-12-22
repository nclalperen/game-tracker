export function toCSV<T extends Record<string, any>>(rows: T[]): string {
if (!rows.length) return "";
const headers = Object.keys(rows[0]);
const esc = (v: any) => {
const s = v == null ? "" : String(v);
return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
return [headers.join(','), ...rows.map(r => headers.map(h => esc(r[h])).join(','))].join('\n');
}


export type CsvTable = {
  headers: string[];
  rows: Record<string, string>[];
  /** The file is a plain list, one "title: link" per line, and has no columns. */
  isList: boolean;
};

/**
 * Read a plain list, or a file separated by commas or semicolons. Cells are trimmed
 * and empty rows left out. `as` settles which of the two it is; without it the text does.
 */
export function parseCSVTable(text: string, as?: "list" | "table"): CsvTable {
  const source = text.replace(/^\uFEFF/, "");
  const list = as === "table" ? null : readList(source, as === "list");
  if (list) return { headers: [LIST_COLUMN], rows: list.map((line) => ({ [LIST_COLUMN]: line })), isList: true };
  const quote = usesSingleQuotes(source) ? "'" : '"';
  const semicolons = splitCells(source, ";", quote);
  const commas = splitCells(source, ",", quote);
  const [headerCells = [], ...lines] = countCells(semicolons) > countCells(commas) ? semicolons : commas;
  const headers = headerCells.map((cell, index) => cell || `column_${index + 1}`);
  const rows = lines
    .filter((cells) => cells.some(Boolean))
    .map((cells) => {
      const row: Record<string, string> = {};
      const width = Math.max(headers.length, cells.length);
      for (let i = 0; i < width; i++) row[headers[i] ?? `column_${i + 1}`] = cells[i] ?? "";
      return row;
    });
  return { headers, rows, isList: false };
}

const LIST_COLUMN = "Title";
const LINK = /https?:\/\//i;

/**
 * The lines of a plain list, or null for a table. A link in the first line shows that
 * the file has no headings. A list may also open with lines of its own, such as "My games",
 * so otherwise it counts whether at least half of the lines are a title and its link.
 * If `isList` is true, that is known already.
 */
function readList(source: string, isList: boolean): string[] | null {
  const lines = source.split(/\r\n|\r|\n/).map((line) => line.trim()).filter(Boolean);
  const [first = "", second = ""] = lines;
  if (!LINK.test(first)) {
    const isSingleCell = !/[,;\t"]/.test(first);
    const startsTheList = isSingleCell && /^"?[^\s"].*[^\s,;"]\s*https?:\/\//i.test(second);
    if (!isList && !startsTheList && lines.filter(isTitleWithLink).length * 2 < lines.length) return null;
    if (/^(games?|(game )?(titles?|names?))$/i.test(first)) lines.shift();
  }
  return lines.map(readListLine);
}

/**
 * True for "Yes, Your Grace: https://...". A comma that sets the link apart, or one without
 * a space behind it, may separate the cells of a table. The one in "40,000" does not.
 */
function isTitleWithLink(line: string): boolean {
  const [, title] = /^(.*[^\s,;"])\s*https?:\/\/[^\s,;"]+"?$/i.exec(line) ?? [];
  return title != null && !/\t|[,;]\S/.test(title.replace(/(\d),(?=\d{3}(?!\d))/g, "$1"));
}

/** Commas belong to the title, except one that only sets the link apart. */
function readListLine(line: string): string {
  return line
    .replace(/^"((?:[^"]|"")*)"/, (_match, text: string) => text.replace(/""/g, '"'))
    .replace(/\s*[,;]\s*(?=https?:\/\/)/i, " ");
}

export function parseCSV(csv: string): Record<string, string>[] {
  return parseCSVTable(csv).rows;
}

/**
 * Some programs quote with ' instead of ". The heading row settles it: a title
 * can start with an apostrophe ('Splosion Man), a column name does not.
 */
function usesSingleQuotes(text: string): boolean {
  return /^\s*'[^'\r\n]*'\s*[,;\r\n]/.test(text);
}

function countCells(lines: string[][]): number {
  return lines.slice(0, 200).reduce((total, cells) => total + cells.length, 0);
}

/** A quote only opens at the start of a cell. Anywhere else it is part of the text, as in "Assassin's Creed". */
function splitCells(text: string, delimiter: string, quote: string): string[][] {
  const lines: string[][] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  const endCell = () => {
    cells.push(cell.trim());
    cell = "";
  };
  const endLine = () => {
    endCell();
    if (cells.length > 1 || cells[0]) lines.push(cells);
    cells = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== quote) cell += ch;
      else if (text[i + 1] === quote) {
        cell += quote;
        i++;
      } else quoted = false;
    } else if (ch === quote && !cell.trim()) {
      quoted = true;
      cell = "";
    } else if (ch === delimiter) endCell();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endLine();
    } else cell += ch;
  }
  if (cell || cells.length) endLine();
  return lines;
}
