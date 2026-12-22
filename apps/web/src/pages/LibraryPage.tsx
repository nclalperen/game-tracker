import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import ReOnboarding from "@/components/ReOnboarding";
import { getLibrarySort, getSetting, setLibrarySort } from "@/db";
import { isTauri } from "@/desktop/bridge";
import { getSteamProfile } from "@/desktop/steamBridge";
import CardGrid from "@/ui/library/CardGrid";
import FilterBar from "@/ui/library/FilterBar";
import {
  filterRows,
  NO_FILTERS,
  SORT_FIELDS,
  sortRows,
  type LibraryFilters,
  type SortField,
  type SortState,
} from "@/ui/library/filters";
import GameCard from "@/ui/library/GameCard";
import GameEditor from "@/ui/library/GameEditor";
import LibraryTable from "@/ui/library/LibraryTable";
import { groupRows, useLibraryRows, type GameGroup, type Row } from "@/ui/library/rows";

const ImportWizard = lazy(() => import("@/components/ImportWizard"));

const NOW_PLAYING_INTERVAL_MS = 60_000;
const TOAST_MS = 4000;

/** The Steam app the person is playing right now. Desktop app only. */
function useNowPlaying(): number | null {
  const [appid, setAppid] = useState<number | null>(null);
  useEffect(() => {
    if (!isTauri) return;
    let cancelled = false;
    const check = async () => {
      const steamId = await getSetting<string>("steam.myId");
      const profile = steamId ? await getSteamProfile(steamId) : null;
      const current = Number(profile?.nowPlayingGameId);
      if (!cancelled) setAppid(current > 0 ? current : null);
    };
    const run = () => void check().catch(() => !cancelled && setAppid(null));
    run();
    const timer = window.setInterval(run, NOW_PLAYING_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);
  return appid;
}

function useSavedSort(): [SortState, (field: SortField) => void] {
  const [sort, setSort] = useState<SortState>({ field: "title", direction: "asc" });
  useEffect(() => {
    let cancelled = false;
    void getLibrarySort().then(
      (stored) => {
        const field = SORT_FIELDS.find((known) => known === stored?.field);
        if (cancelled || !field) return;
        setSort({ field, direction: stored?.direction === "desc" ? "desc" : "asc" });
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);
  const sortBy = (field: SortField) => {
    const next: SortState = {
      field,
      direction: sort.field === field && sort.direction === "asc" ? "desc" : "asc",
    };
    setSort(next);
    void setLibrarySort(next);
  };
  return [sort, sortBy];
}

function useWizard(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    const hide = () => setOpen(false);
    window.addEventListener("gt:show-enrichment", show);
    window.addEventListener("gt:hide-enrichment", hide);
    return () => {
      window.removeEventListener("gt:show-enrichment", show);
      window.removeEventListener("gt:hide-enrichment", hide);
    };
  }, []);
  return [open, setOpen];
}

export default function LibraryPage() {
  const { rows, members, loaded, reload } = useLibraryRows();
  const [view, setView] = useState<"cards" | "table">("cards");
  const [filters, setFilters] = useState<LibraryFilters>(NO_FILTERS);
  const [sort, sortBy] = useSavedSort();
  const [openId, setOpenId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useWizard();
  const [toast, setToast] = useState("");
  const nowPlaying = useNowPlaying();

  const appliedFilters = useDeferredValue(filters);
  const shown = useMemo(() => sortRows(filterRows(rows, appliedFilters), sort), [rows, appliedFilters, sort]);
  const groups = useMemo(() => groupRows(shown), [shown]);
  const editing = editingId ? rows.find((row) => row.id === editingId) : undefined;

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const updateFilters = useCallback((patch: Partial<LibraryFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  }, []);
  const toggleDetails = useCallback((id: string) => setOpenId((prev) => (prev === id ? null : id)), []);
  const edit = useCallback((row: Row) => setEditingId(row.id), []);

  const isEmpty = loaded && rows.length === 0;
  const count = view === "cards" ? groups.length : shown.length;
  const noun = view === "cards" ? "game" : "entry";
  const plural = view === "cards" ? "games" : "entries";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-2xl font-semibold">Library</h1>
        <Link to="/explore" className="inline-flex min-h-6 items-center text-sm font-semibold underline">
          Explore more
        </Link>
      </div>
      <ReOnboarding />

      {isEmpty ? (
        <section className="card space-y-3">
          <h2 className="text-lg font-semibold">Your library is empty</h2>
          <p>Import your games from Steam or a spreadsheet to start.</p>
          <button type="button" className="btn" onClick={() => setWizardOpen(true)}>
            Import games
          </button>
        </section>
      ) : (
        <FilterBar filters={filters} onChange={updateFilters} members={members}>
          <button type="button" className="btn-ghost" onClick={() => setView(view === "cards" ? "table" : "cards")}>
            {view === "cards" ? "Show as table" : "Show as cards"}
          </button>
          <button type="button" className="btn ml-auto" onClick={() => setWizardOpen(true)}>
            Import games
          </button>
        </FilterBar>
      )}

      {loaded && !isEmpty ? (
        <p role="status" className="text-sm">
          {count === 0 ? "No games match these filters." : `${count.toLocaleString()} ${count === 1 ? noun : plural}`}
        </p>
      ) : null}

      {isEmpty ? null : view === "cards" ? (
        <CardGrid<GameGroup>
          items={groups}
          getKey={(group) => group.identityId}
          cardWidth={340}
          gap={12}
          estimateHeight={210}
          label="Games"
          renderCard={(group) => (
            <GameCard
              group={group}
              expanded={openId === group.identityId}
              playingNow={nowPlaying != null && group.identity?.appid === nowPlaying}
              onToggle={toggleDetails}
              onEdit={edit}
            />
          )}
        />
      ) : (
        <LibraryTable rows={shown} sort={sort} onSort={sortBy} onEdit={edit} />
      )}

      <Suspense fallback={null}>
        <ImportWizard open={wizardOpen} onClose={() => setWizardOpen(false)} onImported={reload} />
      </Suspense>

      {editing ? (
        <GameEditor key={editing.id} row={editing} onClose={() => setEditingId(null)} onNotify={setToast} />
      ) : null}

      <div
        role="status"
        className={toast ? "fixed bottom-4 right-4 z-50 rounded-md bg-black/80 px-4 py-2 text-sm text-white" : "sr-only"}
      >
        {toast}
      </div>
    </div>
  );
}
