export function toCSV<T extends Record<string, any>>(rows: T[]): string {
if (!rows.length) return "";
const headers = Object.keys(rows[0]);
const esc = (v: any) => {
const s = v == null ? "" : String(v);
return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
return [headers.join(','), ...rows.map(r => headers.map(h => esc(r[h])).join(','))].join('\n');
}


export type CsvTable = { headers: string[]; rows: Record<string, string>[] };

/** Read a file separated by commas or semicolons. Cells are trimmed and empty rows left out. */
export function parseCSVTable(text: string): CsvTable {
  const source = text.replace(/^\uFEFF/, "");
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
  return { headers, rows };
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
