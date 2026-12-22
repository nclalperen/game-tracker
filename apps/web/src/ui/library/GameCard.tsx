import { lazy, memo, Suspense, useEffect, useId, useRef, useState } from "react";
import clsx from "clsx";
import { pricePerHour } from "@tracker/core";
import GameCover from "@/components/GameCover";
import { getCachedRawgDetail } from "@/data/rawgCache";
import type { RawgGameCache } from "@/db";
import { ErrorBoundary } from "@/ui/ErrorBoundary";
import { formatMoney, formatPaid } from "@/utils/currency";
import { prefetchGameDetails } from "./detailsModule";
import { criticScores, hoursToBeat, type GameGroup, type Row } from "./rows";
import { inferStore, STORE_NAMES } from "./store";

const GameDetails = lazy(() => import("@/components/details/GameDetails"));

const PREFETCH_DELAY_MS = 200;

function formatHours(minutes?: number | null): string | null {
  if (!minutes) return null;
  const hours = minutes / 60;
  return `${hours >= 10 ? Math.round(hours) : Math.round(hours * 10) / 10} h`;
}

/** Only facts that are known. A missing value is left out, not shown as a dash. */
function describe(entry: Row, playingNow: boolean): string[] {
  const hours = hoursToBeat(entry);
  const price = entry.price;
  const perHour = pricePerHour(price, hours ?? undefined);
  const { metacritic, openCritic } = criticScores(entry);
  const played = formatHours(entry.playtimeForeverMin);
  return [
    playingNow ? "Playing now" : entry.status,
    played && `${played} played`,
    hours != null && `${hours} h to beat`,
    price != null && formatPaid(price, entry.currencyCode),
    perHour != null && entry.currencyCode && `${formatMoney(perHour, entry.currencyCode)} per hour`,
    metacritic != null
      ? `Metacritic ${metacritic}`
      : openCritic != null &&
        `${entry.identity?.criticScoreSource === "rawg" ? "RAWG" : "OpenCritic"} ${openCritic}`,
    entry.identity?.platform,
  ].filter((fact): fact is string => Boolean(fact));
}

function useCachedRawg(title?: string): RawgGameCache | null {
  const [detail, setDetail] = useState<RawgGameCache | null>(null);
  useEffect(() => {
    let cancelled = false;
    setDetail(null);
    if (title) {
      void getCachedRawgDetail(title).then((cached) => {
        if (!cancelled && cached) setDetail(cached);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [title]);
  return detail;
}

type GameCardProps = {
  group: GameGroup;
  expanded: boolean;
  playingNow: boolean;
  onToggle: (identityId: string) => void;
  onEdit: (row: Row) => void;
};

function GameCard({ group, expanded, playingNow, onToggle, onEdit }: GameCardProps) {
  const { identity, identityId, entries, best } = group;
  const detailsId = useId();
  const prefetchTimer = useRef<number>();
  const rawg = useCachedRawg(identity?.title);
  const title = identity?.title ?? "Untitled game";
  const store = inferStore(best, rawg?.stores);
  const appid = identity?.appid;
  const installed = Boolean(best.installed || best.installDir || best.installPath);
  const owner = best.member && best.memberId !== "everyone" ? best.member.name : null;
  const context = [
    store ? STORE_NAMES[store] : best.account?.label,
    owner,
    entries.length > 1 && `${entries.length} copies`,
    rawg?.genres?.slice(0, 2).join(", "),
  ].filter(Boolean);

  const cancelPrefetch = () => window.clearTimeout(prefetchTimer.current);
  const schedulePrefetch = () => {
    cancelPrefetch();
    if (!expanded) prefetchTimer.current = window.setTimeout(() => prefetchGameDetails(identityId), PREFETCH_DELAY_MS);
  };
  useEffect(() => cancelPrefetch, []);

  return (
    <article
      className={clsx("card library-card relative", expanded && "library-card--open ring-2 ring-emerald-600")}
      onMouseEnter={schedulePrefetch}
      onMouseLeave={cancelPrefetch}
    >
      <div className="flex gap-4">
        <GameCover identity={identity} size="lg" className="flex-none" />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <h2 className="text-base font-semibold leading-snug [overflow-wrap:anywhere]">
            <button
              type="button"
              className="game-card__open text-left"
              aria-expanded={expanded}
              aria-controls={expanded ? detailsId : undefined}
              onClick={() => onToggle(identityId)}
              onFocus={schedulePrefetch}
              onBlur={cancelPrefetch}
            >
              {title}
            </button>
          </h2>
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
            {describe(best, playingNow).map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
          {context.length ? <p className="text-sm text-zinc-600">{context.join(" · ")}</p> : null}
          <div className="relative z-10 mt-auto flex flex-wrap gap-2 text-sm">
            {appid ? (
              <a href={`steam://${installed ? "run" : "install"}/${appid}`} className="btn" aria-label={`${installed ? "Play" : "Install"} ${title}`}>
                {installed ? "Play" : "Install"}
              </a>
            ) : null}
            <button type="button" className="btn-ghost" onClick={() => onEdit(best)} aria-label={`Edit ${title}`}>
              Edit
            </button>
          </div>
        </div>
      </div>

      {expanded ? (
        <div id={detailsId} className="relative z-10 mt-4">
          <ErrorBoundary title="These details could not be shown">
            <Suspense fallback={<p role="status">Opening details…</p>}>
              <GameDetails identityId={identityId} variant="compact" />
            </Suspense>
          </ErrorBoundary>
        </div>
      ) : null}
    </article>
  );
}

export default memo(GameCard);
