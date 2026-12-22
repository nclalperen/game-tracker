import { useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Games } from "@tracker/core";
import { formatMoney } from "@/utils/currency";

const COLUMNS = ["Title", "Platform", "Status", "Member", "Price", "Hours played"];
const ROW_HEIGHT = 37;
/** In characters. Only the title gets more room than that. */
const WIDEST_COLUMN = 24;

/**
 * Every entry as the import will write it. Only the rows in view are rendered, so every row has
 * the same height and every column a fixed width: neither depends on which rows are in view.
 */
export default function ImportReviewTable({ games: { identities, library } }: { games: Games }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => {
    const identityById = new Map(identities.map((identity) => [identity.id, identity]));
    return library.map(({ id, identityId, status, memberId, price, currencyCode, playtimeForeverMin: minutes }) => {
      const identity = identityById.get(identityId);
      const cells = [
        identity?.title ?? "-",
        identity?.platform ?? "-",
        status,
        memberId ?? "everyone",
        price != null ? formatMoney(price, currencyCode) : "-",
        minutes != null ? String(Number((minutes / 60).toFixed(2))) : "-",
      ];
      return { id, cells };
    });
  }, [identities, library]);
  /** The width of each column after the title. */
  const widths = useMemo(
    () =>
      COLUMNS.slice(1).map((label, index) => {
        const longest = rows.reduce((most, { cells }) => Math.max(most, cells[index + 1].length), label.length);
        // One more than the text has, as letters can be wider than the digit that "ch" stands for.
        return `${Math.min(longest, WIDEST_COLUMN) + 1}ch + 1.5rem`;
      }),
    [rows],
  );
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  });
  const visible = virtualizer.getVirtualItems();
  const before = visible[0]?.start ?? 0;
  const after = visible.length ? virtualizer.getTotalSize() - visible[visible.length - 1].end : 0;
  const spacer = (height: number) =>
    height > 0 ? (
      <tr aria-hidden="true" style={{ height }}>
        <td colSpan={COLUMNS.length} className="!border-0 !p-0" />
      </tr>
    ) : null;

  return (
    <div
      ref={scrollRef}
      role="region"
      aria-label="After the import"
      tabIndex={0}
      className="max-h-64 overflow-auto rounded-md border border-zinc-200"
    >
      <table
        className="table table-fixed border-separate border-spacing-0 whitespace-nowrap"
        style={{ minWidth: `calc(10rem + ${widths.join(" + ")})` }}
        aria-rowcount={rows.length + 1}
      >
        <colgroup>
          <col />
          {widths.map((width, index) => (
            <col key={COLUMNS[index + 1]} style={{ width: `calc(${width})` }} />
          ))}
        </colgroup>
        <thead className="library-table__head sticky top-0 z-10">
          <tr>
            {COLUMNS.map((label) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {spacer(before)}
          {visible.map(({ index }) => {
            const { id, cells } = rows[index];
            return (
              <tr key={id} data-index={index} aria-rowindex={index + 2}>
                {cells.map((text, column) => (
                  <td
                    key={COLUMNS[column]}
                    title={text}
                    className={`truncate !py-0 ${column > 3 ? "tabular-nums" : ""}`}
                    style={{ height: ROW_HEIGHT }}
                  >
                    {text}
                  </td>
                ))}
              </tr>
            );
          })}
          {spacer(after)}
        </tbody>
      </table>
    </div>
  );
}
