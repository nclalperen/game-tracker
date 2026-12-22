import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { defaultRangeExtractor, useWindowVirtualizer, type Range } from "@tanstack/react-virtual";

type Layout = { columns: number; top: number };

/**
 * A card grid that only renders the rows near the screen, so a library of
 * thousands of games stays as light as one of fifty. The page itself scrolls.
 */
export default function CardGrid<T>({
  items,
  getKey,
  renderCard,
  cardWidth,
  gap,
  estimateHeight,
  label,
}: {
  items: T[];
  getKey: (item: T) => string;
  renderCard: (item: T) => ReactNode;
  /** Preferred card width in pixels. Cards shrink to fit narrower screens. */
  cardWidth: number;
  gap: number;
  estimateHeight: number;
  label: string;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout>({ columns: 1, top: 0 });
  const [focusedRow, setFocusedRow] = useState<number | null>(null);

  const measure = useCallback(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const columns = Math.max(1, Math.floor((grid.clientWidth + gap) / (cardWidth + gap)));
    const top = Math.round(grid.getBoundingClientRect().top + window.scrollY);
    setLayout((prev) => (prev.columns === columns && prev.top === top ? prev : { columns, top }));
  }, [cardWidth, gap]);

  // The grid moves when anything above it opens or closes, which changes the page's height.
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    if (gridRef.current) observer.observe(gridRef.current);
    return () => observer.disconnect();
  }, [measure]);

  const { columns, top } = layout;
  const rowCount = Math.ceil(items.length / columns);

  // Keep the row that holds the keyboard focus, or scrolling away would drop the focus.
  const rangeExtractor = useCallback(
    (range: Range) => {
      const rows = defaultRangeExtractor(range);
      if (focusedRow == null || focusedRow >= range.count || rows.includes(focusedRow)) return rows;
      return [...rows, focusedRow].sort((a, b) => a - b);
    },
    [focusedRow],
  );

  const virtualizer = useWindowVirtualizer({
    count: rowCount,
    estimateSize: () => estimateHeight,
    overscan: 2,
    gap,
    scrollMargin: top,
    rangeExtractor,
    getItemKey: (index) => `${columns}:${getKey(items[index * columns])}`,
  });

  return (
    <div
      ref={gridRef}
      role="list"
      aria-label={label}
      className="relative w-full"
      style={{ height: virtualizer.getTotalSize() }}
      onBlur={() => setFocusedRow(null)}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const start = virtualRow.index * columns;
        return (
          <div
            key={virtualRow.key}
            ref={virtualizer.measureElement}
            data-index={virtualRow.index}
            role="presentation"
            className="card-grid__row absolute left-0 top-0 grid w-full items-start justify-center"
            style={{
              gap,
              gridTemplateColumns: `repeat(${columns}, minmax(0, ${cardWidth}px))`,
              transform: `translateY(${virtualRow.start - top}px)`,
            }}
            onFocus={() => setFocusedRow(virtualRow.index)}
          >
            {items.slice(start, start + columns).map((item, offset) => (
              <div key={getKey(item)} role="listitem" aria-setsize={items.length} aria-posinset={start + offset + 1}>
                {renderCard(item)}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
