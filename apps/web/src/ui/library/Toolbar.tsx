import { useEffect, useState } from "react";
import Icon from "@/ui/Icon";
import type { SortState } from "./filters";

export type View = "covers" | "list";

const SEARCH_DELAY_MS = 120;

const SORTS: Array<{ label: string } & SortState> = [
  { label: "Title", field: "title", direction: "asc" },
  { label: "Best score", field: "score", direction: "desc" },
  { label: "Shortest", field: "ttb", direction: "asc" },
  { label: "Longest", field: "ttb", direction: "desc" },
  { label: "Newest", field: "acquired", direction: "desc" },
  { label: "Cheapest per hour", field: "pph", direction: "asc" },
];

const VIEWS: Array<{ view: View; label: string }> = [
  { view: "covers", label: "Covers" },
  { view: "list", label: "List" },
];

export default function Toolbar({
  total,
  search,
  onSearch,
  sort,
  onSort,
  view,
  onView,
  filterCount,
  filtersOpen,
  filtersId,
  onToggleFilters,
  onImport,
}: {
  total: number;
  search: string;
  onSearch: (search: string) => void;
  sort: SortState;
  onSort: (sort: SortState) => void;
  view: View;
  onView: (view: View) => void;
  filterCount: number;
  filtersOpen: boolean;
  filtersId: string;
  onToggleFilters: () => void;
  onImport: () => void;
}) {
  const [typed, setTyped] = useState(search);
  useEffect(() => setTyped(search), [search]);

  // Typing stays instant; the list follows once the typing pauses.
  useEffect(() => {
    if (typed === search) return;
    const timer = window.setTimeout(() => onSearch(typed), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [typed, search, onSearch]);

  const sortIndex = SORTS.findIndex(({ field, direction }) => field === sort.field && direction === sort.direction);

  return (
    <div className={filtersOpen ? "library-toolbar library-toolbar--open" : "library-toolbar"}>
      <h1 className="text-[1.875rem] font-bold leading-10 lg:text-[2rem]">Library</h1>
      <label className="search-field">
        <Icon name="search" size={18} />
        <input
          type="search"
          aria-label="Search games"
          placeholder={`Search ${total.toLocaleString()} ${total === 1 ? "game" : "games"}`}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </label>
      <label className="library-toolbar__sort">
        Sort
        <select value={sortIndex} onChange={(event) => onSort(SORTS[Number(event.target.value)])}>
          {/* The list can sort by more columns than this menu offers. */}
          {sortIndex < 0 ? <option value={-1}>As in the list</option> : null}
          {SORTS.map(({ label }, index) => (
            <option key={label} value={index}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className="library-toolbar__filters btn-ghost"
        aria-expanded={filtersOpen}
        aria-controls={filtersId}
        onClick={onToggleFilters}
      >
        <Icon name="filters" size={18} />
        <span>Filters{filterCount ? ` (${filterCount})` : ""}</span>
      </button>
      <div role="group" aria-label="View" className="library-toolbar__view segmented">
        {VIEWS.map(({ view: choice, label }) => (
          <button key={choice} type="button" aria-pressed={view === choice} aria-label={label} onClick={() => onView(choice)}>
            <Icon name={choice} size={18} />
          </button>
        ))}
      </div>
      <button type="button" className="library-toolbar__import btn" onClick={onImport}>
        <Icon name="plus" size={18} />
        Import
      </button>
    </div>
  );
}
