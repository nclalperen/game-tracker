import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactElement } from "react";
import { defaultRangeExtractor, useWindowVirtualizer, type Range } from "@tanstack/react-virtual";

type Layout = { columns: number; top: number };

const HOLD_MS = 1000;
const HOLD_MARGIN = 16;
const TAKES_OVER = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/**
 * Keeps the title of a game that is being opened where it was clicked. The game that closes for it
 * can take a few thousand pixels away above it. Any input by the person ends the hold.
 */
function useTitleHold() {
  const held = useRef<{ title: Element; top: number; until: number } | null>(null);

  const keep = useCallback(() => {
    if (!held.current) return;
    const { title, top, until } = held.current;
    if (!title.isConnected || performance.now() > until) {
      held.current = null;
      return;
    }
    const moved = title.getBoundingClientRect().top - top;
    if (Math.abs(moved) >= 1) window.scrollBy({ top: moved, behavior: "instant" });
  }, []);

  const hold = useCallback(
    (event: MouseEvent) => {
      const title = (event.target as Element).closest('.game-card__open[aria-expanded="false"]');
      if (!title) return;
      const { top, height } = title.getBoundingClientRect();
      const lowest = window.innerHeight - height - HOLD_MARGIN;
      const wanted = Math.max(HOLD_MARGIN, Math.min(top, lowest));
      held.current = { title, top: wanted, until: performance.now() + HOLD_MS };
      const step = () => {
        keep();
        if (held.current?.title === title) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    },
    [keep],
  );

  useEffect(() => {
    const release = () => {
      held.current = null;
    };
    for (const type of TAKES_OVER) window.addEventListener(type, release, { capture: true, passive: true });
    return () => {
      release();
      for (const type of TAKES_OVER) window.removeEventListener(type, release, { capture: true });
    };
  }, []);

  return { hold, keep };
}

/** An opened game takes its whole row, so it comes first there, for the eye and for the Tab key alike. */
function openedFirst<T>(cards: Array<{ item: T; card: ReactElement<{ expanded: boolean }> }>) {
  return [...cards].sort((a, b) => Number(b.card.props.expanded) - Number(a.card.props.expanded));
}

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
  /** The card says in `expanded` whether its game is open. */
  renderCard: (item: T) => ReactElement<{ expanded: boolean }>;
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

  // After every render, before it is painted. Declared last, so it corrects what the virtualizer did.
  const { hold, keep } = useTitleHold();
  useLayoutEffect(keep);

  return (
    <div
      ref={gridRef}
      role="list"
      aria-label={label}
      className="relative w-full"
      style={{ height: virtualizer.getTotalSize() }}
      onClickCapture={hold}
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
            {openedFirst(
              items.slice(start, start + columns).map((item) => ({ item, card: renderCard(item) })),
            ).map(({ item, card }, offset) => (
              <div key={getKey(item)} role="listitem" aria-setsize={items.length} aria-posinset={start + offset + 1}>
                {card}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
