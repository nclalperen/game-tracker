import { useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Games } from "@tracker/core";
import { formatMoney } from "@/utils/currency";

const COLUMNS = ["Title", "Platform", "Status", "Member", "Price", "Hours played"];
const ROW_HEIGHT = 37;

/** Every entry as the import will write it. Only the rows in view are rendered. */
export default function ImportReviewTable({ games: { identities, library } }: { games: Games }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const identityById = useMemo(() => new Map(identities.map((identity) => [identity.id, identity])), [identities]);
  const virtualizer = useVirtualizer({
    count: library.length,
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
        <td colSpan={COLUMNS.length} />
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
      <table className="table whitespace-nowrap" aria-rowcount={library.length + 1}>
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
            const { id, identityId, status, memberId, price, currencyCode, playtimeForeverMin: minutes } = library[index];
            const identity = identityById.get(identityId);
            return (
              <tr key={id} ref={virtualizer.measureElement} data-index={index} aria-rowindex={index + 2}>
                <td className="min-w-[10rem] whitespace-normal">{identity?.title ?? "-"}</td>
                <td>{identity?.platform ?? "-"}</td>
                <td>{status}</td>
                <td>{memberId ?? "everyone"}</td>
                <td className="tabular-nums">{price != null ? formatMoney(price, currencyCode) : "-"}</td>
                <td className="tabular-nums">{minutes != null ? Number((minutes / 60).toFixed(2)) : "-"}</td>
              </tr>
            );
          })}
          {spacer(after)}
        </tbody>
      </table>
    </div>
  );
}
