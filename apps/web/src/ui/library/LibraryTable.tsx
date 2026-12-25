import { useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import clsx from "clsx";
import { pricePerHour } from "@tracker/core";
import { formatMoney, formatPaid } from "@/utils/currency";
import type { SortField, SortState } from "./filters";
import { criticScores, hoursToBeat, type Row } from "./rows";

type Column = { field: SortField; label: string; numeric?: boolean; render: (row: Row) => string | number | null | undefined };

const COLUMNS: Column[] = [
  { field: "title", label: "Title", render: (row) => row.identity?.title },
  { field: "platform", label: "Platform", render: (row) => row.identity?.platform },
  { field: "status", label: "Status", render: (row) => row.status },
  {
    field: "price",
    label: "Price",
    numeric: true,
    render: (row) => (row.price != null ? formatPaid(row.price, row.currencyCode) : null),
  },
  { field: "ttb", label: "Hours to beat", numeric: true, render: hoursToBeat },
  {
    field: "pph",
    label: "Price per hour",
    numeric: true,
    render: (row) => {
      const value = pricePerHour(row.price, hoursToBeat(row) ?? undefined);
      return value != null && row.currencyCode ? formatMoney(value, row.currencyCode) : null;
    },
  },
  { field: "oc", label: "OpenCritic", numeric: true, render: (row) => criticScores(row).openCritic },
  { field: "mc", label: "Metacritic", numeric: true, render: (row) => criticScores(row).metacritic },
  { field: "acquired", label: "Acquired", render: (row) => row.acquiredAt?.slice(0, 10) },
];

const ROW_HEIGHT = 45;

/** The library as a sortable table. Only the rows in view are rendered. */
export default function LibraryTable({
  rows,
  sort,
  onSort,
  openId,
  onOpen,
  onEdit,
}: {
  rows: Row[];
  sort: SortState;
  onSort: (field: SortField) => void;
  openId: string | null;
  onOpen: (identityId: string) => void;
  onEdit: (row: Row) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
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
        <td colSpan={COLUMNS.length + 1} />
      </tr>
    ) : null;

  return (
    // The height limit is what makes virtualization work: without it every row counts as in view.
    <div
      ref={scrollRef}
      role="region"
      aria-label="Library table"
      tabIndex={0}
      className="card max-h-[75vh] scroll-pr-20 overflow-auto !p-0"
    >
      <table className="w-full whitespace-nowrap text-sm" aria-rowcount={rows.length + 1}>
        <thead className="library-table__head sticky top-0 z-10">
          <tr>
            {COLUMNS.map(({ field, label, numeric }) => {
              const active = sort.field === field;
              return (
                <th
                  key={field}
                  scope="col"
                  className={clsx("px-3 py-1", numeric ? "text-right" : "text-left")}
                  aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : undefined}
                >
                  <button type="button" className="min-h-8 font-semibold" onClick={() => onSort(field)}>
                    {label}
                    <span aria-hidden="true" className={clsx("ml-1", !active && "invisible")}>
                      {sort.direction === "asc" ? "↑" : "↓"}
                    </span>
                  </button>
                </th>
              );
            })}
            <th scope="col" className="library-table__edit px-3 py-1">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {spacer(before)}
          {visible.map(({ index }) => {
            const row = rows[index];
            return (
              <tr
                key={row.id}
                ref={virtualizer.measureElement}
                data-index={index}
                aria-rowindex={index + 2}
                className={clsx("border-t border-line", openId === row.identityId && "bg-fill")}
              >
                {COLUMNS.map(({ field, numeric, render }) =>
                  field === "title" ? (
                    <th key={field} scope="row" className="max-w-xs px-3 text-left font-semibold">
                      <button
                        type="button"
                        className="block min-h-11 w-full truncate text-left"
                        data-game={row.identityId}
                        aria-expanded={openId === row.identityId}
                        onClick={() => onOpen(row.identityId)}
                      >
                        {render(row) ?? "Untitled game"}
                      </button>
                    </th>
                  ) : (
                    <td key={field} className={clsx("px-3 py-1", numeric && "text-right tabular-nums")}>
                      {render(row)}
                    </td>
                  ),
                )}
                <td className="library-table__edit px-3 text-right">
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => onEdit(row)}
                    aria-label={`Edit ${row.identity?.title ?? "untitled game"}`}
                  >
                    Edit
                  </button>
                </td>
              </tr>
            );
          })}
          {spacer(after)}
        </tbody>
      </table>
    </div>
  );
}
