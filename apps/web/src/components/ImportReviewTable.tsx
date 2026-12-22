import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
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
 * Long titles are cut there, so the line above the table shows the whole title of the picked row.
 */
export default function ImportReviewTable({ games: { identities, library } }: { games: Games }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLTableSectionElement>(null);
  const lineRef = useRef<HTMLParagraphElement>(null);
  const lineId = useId();
  /** The id of the picked entry, as its place can change when the table is renewed. */
  const [pickedId, setPickedId] = useState<string | null>(null);
  /** True while the browser is on its way to the row that End or Home picked. */
  const onTheWay = useRef(false);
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

  const pickedIndex = rows.findIndex(({ id }) => id === pickedId);

  useEffect(() => {
    const region = scrollRef.current;
    const arrived = () => {
      onTheWay.current = false;
    };
    region?.addEventListener("scrollend", arrived);
    return () => region?.removeEventListener("scrollend", arrived);
  }, []);

  const pick = (index: number) => {
    setPickedId(rows[index].id);
    lineRef.current?.scrollIntoView({ block: "nearest" });
  };

  const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !rows.length) return;
    const last = rows.length - 1;
    const region = event.currentTarget;
    if (event.key === "End" || event.key === "Home") {
      // The browser itself scrolls there.
      onTheWay.current = true;
      pick(event.key === "End" ? last : 0);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();

    // The heading covers the top of the scrolled part. Half a pixel is lost to rounding on some screens.
    const room = region.clientHeight - (headRef.current?.offsetHeight ?? 0);
    const firstInView = Math.min(last, Math.ceil((region.scrollTop - 1) / ROW_HEIGHT));
    const lastInView = Math.min(last, Math.floor((region.scrollTop + room + 1) / ROW_HEIGHT) - 1);
    const step = event.key === "ArrowDown" ? 1 : -1;
    let index = pickedIndex + step;
    if (pickedIndex < 0) index = firstInView;
    else if (!onTheWay.current && pickedIndex < firstInView) index = firstInView;
    else if (!onTheWay.current && pickedIndex > lastInView) index = lastInView;
    index = Math.max(0, Math.min(last, index));

    const top = index * ROW_HEIGHT;
    region.scrollTop = Math.max(top + ROW_HEIGHT - room, Math.min(top, region.scrollTop));
    region.scrollIntoView({ block: "nearest" });
    pick(index);
  };

  return (
    <div className="space-y-1">
      <p ref={lineRef} id={lineId} aria-live="polite" className="min-h-10 break-words sm:min-h-5">
        {pickedIndex < 0 ? (
          <span className="text-zinc-600">Pick a row to read its whole title.</span>
        ) : (
          <strong>{rows[pickedIndex].cells[0]}</strong>
        )}
      </p>
      <div
        ref={scrollRef}
        role="region"
        aria-label="After the import"
        aria-describedby={lineId}
        onKeyDown={handleKey}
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
          <thead ref={headRef} className="library-table__head sticky top-0 z-10">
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
                <tr
                  key={id}
                  data-index={index}
                  aria-rowindex={index + 2}
                  aria-current={index === pickedIndex || undefined}
                  className="cursor-pointer"
                  onClick={() => pick(index)}
                >
                  {cells.map((text, column) => (
                    <td
                      key={COLUMNS[column]}
                      title={text}
                      className={`truncate !py-0 ${column > 3 ? "tabular-nums" : ""} ${index === pickedIndex ? "bg-emerald-500/20" : ""}`}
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
    </div>
  );
}
