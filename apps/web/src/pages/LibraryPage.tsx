import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { formatMinutes } from "@tracker/core";
import { TimePicker, useAvailableMinutes } from "@/ally/TimePicker";
import Modal from "@/components/Modal";
import ReOnboarding from "@/components/ReOnboarding";
import { getLibrarySort, getSetting, setLibrarySort } from "@/db";
import { isTauri } from "@/desktop/bridge";
import { getSteamProfile } from "@/desktop/steamBridge";
import EmptyState from "@/ui/EmptyState";
import { ErrorBoundary } from "@/ui/ErrorBoundary";
import Icon from "@/ui/Icon";
import CoverShelf from "@/ui/library/CoverShelf";
import FilterPanel from "@/ui/library/FilterPanel";
import {
  ALL,
  countPanelFilters,
  filterRows,
  NO_FILTERS,
  SORT_FIELDS,
  sortRows,
  type LibraryFilters,
  type SortField,
  type SortState,
} from "@/ui/library/filters";
import GameEditor from "@/ui/library/GameEditor";
import LibraryTable from "@/ui/library/LibraryTable";
import PlayingNow from "@/ui/library/PlayingNow";
import { groupRows, reloadLibrary, STATUSES, useLibrary } from "@/ui/library/rows";
import Toolbar, { type View } from "@/ui/library/Toolbar";
import { useShelves } from "@/ui/Navigation";
import { HAS_DETAILS_PANE, HAS_SIDE_NAV, useMediaQuery } from "@/ui/useMediaQuery";

const GameDetails = lazy(() => import("@/components/details/GameDetails"));
const ImportWizard = lazy(() => import("@/components/ImportWizard"));

const NOW_PLAYING_INTERVAL_MS = 60_000;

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

function useSavedSort(): [SortState, (sort: SortState) => void] {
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
  const choose = ({ field, direction }: SortState) => {
    setSort({ field, direction });
    void setLibrarySort({ field, direction });
  };
  return [sort, choose];
}

/**
 * The open game lives in the address. On a phone it fills the screen, so the
 * back button has to close it; beside the grid it only replaces the address.
 */
function useOpenGame(hasPane: boolean) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const openId = params.get("game");

  const setOpenId = (id: string | null) => {
    if (!id && state?.openedHere) {
      navigate(-1);
      return;
    }
    const next = new URLSearchParams(params);
    if (id) next.set("game", id);
    else next.delete("game");
    setParams(next, id && !hasPane ? { state: { openedHere: true } } : { replace: true });
  };
  return [openId, setOpenId] as const;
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
  const { rows, members, loaded } = useLibrary();
  const hasPane = useMediaQuery(HAS_DETAILS_PANE);
  const hasSideNav = useMediaQuery(HAS_SIDE_NAV);
  const [params] = useSearchParams();
  const shelf = STATUSES.find((status) => status === params.get("shelf")) ?? null;
  const shelves = useShelves();
  const [openId, setOpenId] = useOpenGame(hasPane);

  const [view, setView] = useState<View>("covers");
  const [filters, setFilters] = useState<LibraryFilters>(NO_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const [sort, setSort] = useSavedSort();
  const [minutes, setMinutes] = useAvailableMinutes();
  const [timed, setTimed] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useWizard();
  const nowPlaying = useNowPlaying();

  const updateFilters = useCallback((patch: Partial<LibraryFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  }, []);
  const search = useCallback((text: string) => updateFilters({ search: text }), [updateFilters]);

  const applied = useDeferredValue(
    useMemo<LibraryFilters>(
      () => ({ ...filters, status: shelf ?? ALL, maxMinutesLeft: timed ? minutes : null }),
      [filters, shelf, timed, minutes],
    ),
  );
  const shown = useMemo(() => sortRows(filterRows(rows, applied), sort), [rows, applied, sort]);
  const groups = useMemo(() => groupRows(shown), [shown]);
  const openRow = openId ? rows.find((row) => row.identityId === openId) : undefined;
  const editing = editingId ? rows.find((row) => row.id === editingId) : undefined;

  // A new shelf starts at its first game.
  const lastShelf = useRef(shelf);
  useEffect(() => {
    if (lastShelf.current !== shelf) window.scrollTo(0, 0);
    lastShelf.current = shelf;
  }, [shelf]);

  // The grid keeps the same handler, so opening a game doesn't redraw every cover.
  const latest = useRef({ openId, setOpenId });
  latest.current = { openId, setOpenId };
  const toggleGame = useCallback((id: string) => {
    latest.current.setOpenId(latest.current.openId === id ? null : id);
  }, []);

  const paneRef = useRef<HTMLElement>(null);
  const paneOpen = hasPane && openRow != null;
  useEffect(() => {
    if (paneOpen) paneRef.current?.focus({ preventScroll: true });
  }, [paneOpen, openId]);
  const closePane = () => {
    const card = document.querySelector<HTMLElement>(`[data-game="${CSS.escape(openId ?? "")}"]`);
    card?.focus({ preventScroll: true });
    setOpenId(null);
  };

  const sortByColumn = (field: SortField) =>
    setSort({ field, direction: sort.field === field && sort.direction === "asc" ? "desc" : "asc" });

  const panelFilterCount = countPanelFilters(filters);
  const untouched = !shelf && !filters.search && !panelFilterCount && !timed;
  const heading = timed ? `Games you can finish in ${formatMinutes(minutes)}` : shelf ?? "All games";
  const count = view === "covers" ? groups.length : shown.length;

  const details = openRow ? (
    <ErrorBoundary key={openRow.identityId} title="These details could not be shown">
      <Suspense fallback={<p role="status">Opening details…</p>}>
        <GameDetails identityId={openRow.identityId} onEdit={setEditingId} />
      </Suspense>
    </ErrorBoundary>
  ) : null;
  const openTitle = openRow?.identity?.title ?? "Untitled game";

  return (
    <div className={paneOpen ? "library library--with-details" : "library"}>
      <div className="library__games">
        {loaded && !rows.length ? (
          <>
            <h1 className="text-[2rem] font-bold leading-10">Library</h1>
            <ReOnboarding />
          </>
        ) : (
          <>
            <Toolbar
              total={shelves[0].count}
              search={filters.search}
              onSearch={search}
              sort={sort}
              onSort={setSort}
              view={view}
              onView={setView}
              filterCount={panelFilterCount}
              filtersOpen={filtersOpen}
              filtersId={filtersId}
              onToggleFilters={() => setFiltersOpen((open) => !open)}
              onImport={() => setWizardOpen(true)}
            />
            {filtersOpen ? (
              <FilterPanel id={filtersId} filters={filters} onChange={updateFilters} members={members} />
            ) : null}
            {hasSideNav ? null : (
              <nav aria-label="Shelves" className="shelf-chips">
                {shelves.map(({ label, count: games, to, current }) => (
                  <Link key={to} to={to} aria-current={current ? "page" : undefined}>
                    {label} {games.toLocaleString()}
                  </Link>
                ))}
              </nav>
            )}
            {loaded ? <ReOnboarding /> : null}
            {hasSideNav && untouched && !paneOpen ? <PlayingNow groups={groups} onOpen={toggleGame} /> : null}

            <section aria-labelledby="shelf-heading" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="flex items-baseline gap-2">
                  <h2 id="shelf-heading" className="text-lg font-bold">
                    {heading}
                  </h2>
                  <p role="status" className="text-sm tabular-nums text-muted">
                    {loaded ? count.toLocaleString() : ""}
                    <span className="sr-only">{view === "covers" ? " games" : " entries"}</span>
                  </p>
                </div>
                {timed ? (
                  <>
                    <div className="order-1 w-full sm:order-none sm:ml-auto sm:w-auto">
                      <TimePicker minutes={minutes} onChange={setMinutes} />
                    </div>
                    <button
                      type="button"
                      className="btn-ghost btn-icon ml-auto sm:ml-0"
                      aria-label="Show games of any length"
                      onClick={() => setTimed(false)}
                    >
                      <Icon name="close" size={18} />
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn-ghost ml-auto" onClick={() => setTimed(true)}>
                    <Icon name="clock" size={18} />
                    How long have you got?
                  </button>
                )}
              </div>

              {loaded && !shown.length ? (
                <EmptyState
                  title={timed ? `Nothing here fits ${formatMinutes(minutes)}` : "No games match"}
                  text={
                    timed
                      ? "This only counts games with a known length. Try more time or another shelf."
                      : "Try another shelf, search or filter."
                  }
                />
              ) : view === "covers" ? (
                <CoverShelf
                  groups={groups}
                  openId={openId}
                  nowPlaying={nowPlaying}
                  showLetters={hasSideNav && !paneOpen && sort.field === "title" && sort.direction === "asc"}
                  onOpen={toggleGame}
                />
              ) : (
                <LibraryTable
                  rows={shown}
                  sort={sort}
                  onSort={sortByColumn}
                  openId={openId}
                  onOpen={toggleGame}
                  onEdit={(row) => setEditingId(row.id)}
                />
              )}
            </section>
          </>
        )}
      </div>

      {paneOpen ? (
        <aside
          ref={paneRef}
          tabIndex={-1}
          aria-label={`${openTitle} details`}
          className="details-pane"
          onKeyDown={(event) => {
            if (event.key === "Escape") closePane();
          }}
        >
          <button
            type="button"
            className="details-pane__close btn-ghost btn-quiet btn-icon"
            aria-label="Close details"
            onClick={closePane}
          >
            <Icon name="close" size={22} />
          </button>
          {details}
        </aside>
      ) : (
        <Modal open={!hasPane && openRow != null} title={`${openTitle} details`} size="full" onClose={() => setOpenId(null)}>
          {details}
        </Modal>
      )}

      <Suspense fallback={null}>
        <ImportWizard open={wizardOpen} onClose={() => setWizardOpen(false)} onImported={reloadLibrary} />
      </Suspense>
      {editing ? <GameEditor key={editing.id} row={editing} onClose={() => setEditingId(null)} /> : null}
    </div>
  );
}
