import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { defaultRangeExtractor, useWindowVirtualizer, type Range } from "@tanstack/react-virtual";

export type CardGridHandle = { scrollToItem: (index: number) => void };

type Layout = { width: number; top: number; rem: number };

const ROW_GAP = 24;

/** Three covers across on a phone, about eight on a laptop. */
function columnsFor(width: number) {
  const [minWidth, gap] = width < 640 ? [100, 12] : [120, 20];
  const columns = Math.max(1, Math.floor((width + gap) / (minWidth + gap)));
  return { columns, gap, cardWidth: (width - gap * (columns - 1)) / columns };
}

/**
 * A grid of covers that only renders the rows near the screen, so a library of
 * thousands of games stays as light as one of fifty. The page itself scrolls.
 */
export default function CardGrid<T>({
  items,
  getKey,
  renderCard,
  textHeight,
  activeKey,
  onTopRowChange,
  label,
  handle,
}: {
  items: T[];
  getKey: (item: T) => string;
  renderCard: (item: T) => ReactNode;
  /** Height of the text under a cover, in rem. */
  textHeight: number;
  /** The open item. It stays rendered and in view when the grid changes width. */
  activeKey?: string | null;
  /** Called with the first and last index of the row at the top of the screen. */
  onTopRowChange?: (first: number, last: number) => void;
  label: string;
  handle?: Ref<CardGridHandle>;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout>({ width: 0, top: 0, rem: 16 });
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);

  // The grid moves when anything above it opens or closes, which changes the page's height.
  useLayoutEffect(() => {
    const measure = () => {
      const grid = gridRef.current;
      if (!grid) return;
      const width = grid.clientWidth;
      const top = Math.round(grid.getBoundingClientRect().top + window.scrollY);
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setLayout((prev) => (prev.width === width && prev.top === top && prev.rem === rem ? prev : { width, top, rem }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    if (gridRef.current) observer.observe(gridRef.current);
    return () => observer.disconnect();
  }, []);

  const { columns, gap, cardWidth } = columnsFor(layout.width);
  const rowHeight = Math.round(cardWidth * 1.5 + textHeight * layout.rem);
  const activeIndex = activeKey == null ? -1 : items.findIndex((item) => getKey(item) === activeKey);

  // Keep the rows with the keyboard focus and the open game, or scrolling away would drop the focus.
  const rangeExtractor = useCallback(
    (range: Range) => {
      const rows = new Set(defaultRangeExtractor(range));
      for (const index of [focusedIndex, activeIndex]) {
        const row = index == null || index < 0 ? -1 : Math.floor(index / columns);
        if (row >= 0 && row < range.count) rows.add(row);
      }
      return [...rows].sort((a, b) => a - b);
    },
    [focusedIndex, activeIndex, columns],
  );

  const virtualizer = useWindowVirtualizer({
    count: layout.width ? Math.ceil(items.length / columns) : 0,
    estimateSize: () => rowHeight,
    overscan: 2,
    gap: ROW_GAP,
    scrollMargin: layout.top,
    rangeExtractor,
  });

  const topRow = virtualizer.range?.startIndex ?? 0;
  const anchor = useRef(-1);

  // Every row has the same height, so a new width means measuring all of them again.
  useLayoutEffect(() => {
    virtualizer.measure();
    if (anchor.current >= 0) {
      virtualizer.scrollToIndex(Math.floor(anchor.current / columns), { align: "auto" });
    }
  }, [virtualizer, rowHeight, columns]);

  useEffect(() => {
    if (activeIndex >= 0) anchor.current = activeIndex;
    else if (window.scrollY > layout.top) anchor.current = topRow * columns;
    else anchor.current = -1;
  }, [activeIndex, topRow, columns, layout.top]);

  useEffect(
    () => onTopRowChange?.(topRow * columns, (topRow + 1) * columns - 1),
    [onTopRowChange, topRow, columns],
  );

  useImperativeHandle(
    handle,
    () => ({ scrollToItem: (index) => virtualizer.scrollToIndex(Math.floor(index / columns), { align: "start" }) }),
    [virtualizer, columns],
  );

  return (
    <div
      ref={gridRef}
      role="list"
      aria-label={label}
      className="relative w-full"
      style={{ height: virtualizer.getTotalSize() }}
      onBlur={() => setFocusedIndex(null)}
    >
      {virtualizer.getVirtualItems().flatMap((row) =>
        items.slice(row.index * columns, (row.index + 1) * columns).map((item, column) => {
          const index = row.index * columns + column;
          return (
            <div
              key={getKey(item)}
              role="listitem"
              aria-setsize={items.length}
              aria-posinset={index + 1}
              className="absolute"
              style={{ width: cardWidth, left: column * (cardWidth + gap), top: row.start - layout.top }}
              onFocus={() => setFocusedIndex(index)}
            >
              {renderCard(item)}
            </div>
          );
        }),
      )}
    </div>
  );
}
