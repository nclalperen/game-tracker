import { useEffect, useId, useMemo, useState } from "react";
import clsx from "clsx";
import { pricePerHour } from "@tracker/core";
import GameCover from "@/components/GameCover";
import { useVendorFlag } from "@/state/vendorFlags";
import { formatMoney, formatPaid } from "@/utils/currency";
import FinishPlanner from "./FinishPlanner";
import RawgNotice from "./RawgNotice";
import { AchievementsTab, MediaTab, NewsTab, OverviewTab, StoresTab } from "./tabs";
import type { GameDetailsData } from "./types";
import { markGameDetailsOpened, useGameDetails } from "./useGameDetails";

export { invalidateGameDetails, prefetchGameDetails, resetSteamUserIdCache } from "./useGameDetails";

function formatReleaseDate(value: string | null) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function DetailSkeleton() {
  return (
    <div className="space-y-6">
      <div className="h-6 w-1/2 animate-pulse rounded bg-zinc-200" />
      <div className="h-48 w-full animate-pulse rounded bg-zinc-200" />
      <div className="space-y-2">
        <div className="h-4 w-full animate-pulse rounded bg-zinc-200" />
        <div className="h-4 w-5/6 animate-pulse rounded bg-zinc-200" />
        <div className="h-4 w-3/4 animate-pulse rounded bg-zinc-200" />
      </div>
    </div>
  );
}

type TabKey = "media" | "overview" | "stores" | "news" | "achievements";

const TAB_CONFIG: Array<{ key: TabKey; label: string; description: string }> = [
  { key: "media", label: "Media", description: "Screenshots and trailers" },
  { key: "overview", label: "Overview", description: "Summary and credits" },
  { key: "stores", label: "Stores", description: "Where to buy" },
  { key: "news", label: "News", description: "Steam community updates" },
  { key: "achievements", label: "Achievements", description: "Personal progress" },
];

function ScoreBadge({ badge }: { badge: GameDetailsData["criticBadge"] }) {
  if (!badge) return null;
  const baseClass =
    badge.source === "metacritic"
      ? "bg-blue-600"
      : badge.source === "opencritic"
        ? "bg-emerald-600"
        : "bg-indigo-600";
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-semibold text-white",
        baseClass,
      )}
      aria-label={badge.aria}
    >
      <span>{badge.label}</span>
      <span>{badge.value}</span>
    </span>
  );
}

function TtbBadge({ ttb }: { ttb: GameDetailsData["ttb"] }) {
  if (ttb.value == null) return null;
  return (
    <span
      className="inline-flex items-center gap-1 rounded bg-zinc-200 px-2 py-1 text-xs font-semibold text-zinc-700"
      aria-label={ttb.aria}
    >
      <span>{ttb.sourceLabel ?? "TTB"}</span>
      <span>{ttb.value}h</span>
    </span>
  );
}

type GameDetailsVariant = "full" | "compact";

export default function GameDetails({
  identityId,
  variant = "full",
}: {
  identityId: string;
  variant?: GameDetailsVariant;
}) {
  const rawgEnabled = useVendorFlag("rawg");
  const metacriticEnabled = useVendorFlag("metacritic");
  const { state, retry } = useGameDetails(identityId, { rawgEnabled, metacriticEnabled });
  const [activeTab, setTab] = useState<TabKey>(variant === "compact" ? "overview" : "media");
  const tabBaseId = useId();

  useEffect(() => {
    if (state.status === "ready") {
      markGameDetailsOpened(identityId);
    }
  }, [identityId, state.status]);

  const data = state.status === "ready" ? state.data : null;
  const primaryEntry = data?.libraryItems[0] ?? null;

  const steamPrice = data?.steamPrice ?? null;
  const paid =
    primaryEntry?.price != null && Number.isFinite(Number(primaryEntry.price))
      ? { amount: Number(primaryEntry.price), currency: primaryEntry.currencyCode ?? null }
      : null;
  const valuePerHour = useMemo(() => {
    const price = paid?.currency || paid?.amount === 0 ? paid : steamPrice;
    const hours = data?.ttb.value;
    if (!price || hours == null || !Number.isFinite(hours) || hours <= 0) return null;
    const value = pricePerHour(price.amount, hours);
    return value == null ? null : formatMoney(value, price.currency);
  }, [data?.ttb.value, paid?.amount, paid?.currency, steamPrice]);

  const steamStats = useMemo(() => {
    if (!data) return null;
    const owned = data.steamOwned;
    const recent = data.steamRecent;
    if (!owned && !recent) return null;
    const formatHours = (minutes?: number | null) => {
      if (minutes == null || !Number.isFinite(minutes)) return "—";
      const hours = minutes / 60;
      return hours >= 10 ? `${Math.round(hours)} h` : `${Math.round(hours * 10) / 10} h`;
    };
    const total = formatHours(owned?.playtimeForeverMin ?? recent?.playtimeForeverMin);
    const recentLabel = formatHours(recent?.playtimeTwoWeeksMin ?? owned?.playtimeTwoWeeksMin);
    const lastPlayedISO = recent?.lastPlayedAtISO ?? owned?.lastPlayedAtISO ?? null;
    const lastPlayed = lastPlayedISO ? new Date(lastPlayedISO).toLocaleDateString() : null;
    return { total, recent: recentLabel, lastPlayed };
  }, [data]);

  const remainingHours = useMemo(() => {
    if (!data) return null;
    const totalTtb = data.ttb.value;
    if (totalTtb == null || !Number.isFinite(totalTtb)) return null;
    const playedMinutes =
      data.steamOwned?.playtimeForeverMin ??
      data.libraryItems[0]?.playtimeForeverMin ??
      null;
    const playedHours = playedMinutes != null && Number.isFinite(playedMinutes) ? playedMinutes / 60 : 0;
    const remaining = Math.max(totalTtb - playedHours, 0);
    if (!Number.isFinite(remaining) || remaining <= 0) return 0;
    return remaining;
  }, [data]);

  if (state.status === "error") {
    return (
      <div className="space-y-4" role="alert">
        <h2 id="game-details-title" className="text-xl font-semibold text-zinc-800">
          {state.notFound ? "This game is no longer in your library" : "This game's saved data could not be read"}
        </h2>
        {state.notFound ? null : (
          <button type="button" className="btn" onClick={retry}>
            Try again
          </button>
        )}
      </div>
    );
  }

  if (!data) {
    return <DetailSkeleton />;
  }

  const releaseDisplay = formatReleaseDate(data.releaseDate);
  const genreHighlights = data.genres.slice(0, 4);
  const currentPlayersLabel =
    data.steamCurrentPlayers != null
      ? data.steamCurrentPlayers.toLocaleString(undefined, { maximumFractionDigits: 0 })
      : null;
  const appid = data.identity.appid ?? null;
  const steamStoreUrl = appid ? `https://store.steampowered.com/app/${appid}/` : null;
  // Playtime only shows that a game was played once, not that it is on this computer.
  const installed = Boolean(primaryEntry?.installed || primaryEntry?.installDir || primaryEntry?.installPath);
  const primaryActionHref =
    appid != null ? (installed ? `steam://run/${appid}` : `steam://install/${appid}`) : null;
  const tabButtonId = (key: TabKey) => `${tabBaseId}-${key}-tab`;
  const tabPanelId = (key: TabKey) => `${tabBaseId}-${key}-panel`;
  const showHero = variant === "full";
  const prioritizedCritic =
    data.criticBadge?.value != null
      ? { value: data.criticBadge.value, source: data.criticBadge.label }
      : data.criticSources.find((source) => source.value != null) ?? null;
  const criticSnapshotLabel = prioritizedCritic
    ? `${prioritizedCritic.value} (${prioritizedCritic.source})`
    : "-";

  return (
    <div
      className="space-y-6"
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      {showHero ? (
        <section className="rounded-3xl border border-emerald-100 bg-white p-4 shadow-sm sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <h2 id="game-details-title" className="text-2xl font-semibold leading-tight text-zinc-900">
                {data.identity.title ?? "Untitled game"}
              </h2>
              {primaryEntry?.status ? (
                <p className="text-sm text-zinc-500">
                  Library status <span className="font-medium text-zinc-700">{primaryEntry.status}</span>
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-start gap-3">
              <div className="h-28 w-20 overflow-hidden rounded border border-zinc-200 bg-zinc-100">
                <GameCover identity={data.identity} size="md" />
              </div>
              {appid ? (
                <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
                  {primaryActionHref ? (
                    <a
                      href={primaryActionHref}
                      className="btn rounded-full px-4 py-2 text-sm font-semibold"
                      onClick={(event) => event.stopPropagation()}
                    >
                      {installed ? "Play" : "Install"}
                    </a>
                  ) : null}
                  {steamStoreUrl ? (
                    <a
                      href={steamStoreUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-ghost rounded-full px-4 py-2 text-sm font-semibold"
                      onClick={(event) => event.stopPropagation()}
                    >
                      Open Store
                    </a>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {data.criticBadge ? <ScoreBadge badge={data.criticBadge} /> : null}
            <TtbBadge ttb={data.ttb} />
            {steamPrice ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-zinc-100 px-2.5 py-1 text-xs font-semibold text-zinc-700">
                On Steam {formatMoney(steamPrice.amount, steamPrice.currency)}
                {steamPrice.discountPercent ? (
                  <span className="ml-1 font-medium text-emerald-600">-{steamPrice.discountPercent}%</span>
                ) : null}
              </span>
            ) : null}
            {valuePerHour ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-zinc-100 px-2.5 py-1 text-xs font-semibold text-zinc-700">
                {valuePerHour} per hour
              </span>
            ) : null}
            {currentPlayersLabel ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-600">
                Players now {currentPlayersLabel}
              </span>
            ) : null}
            {data.identity.platform ? (
              <span className="inline-flex items-center rounded-full border border-zinc-200 bg-zinc-100 px-3 py-1 text-xs font-semibold text-zinc-700">
                {data.identity.platform}
              </span>
            ) : null}
            {genreHighlights.map((genre) => (
              <span
                key={genre}
                className="rounded-full border border-zinc-200 bg-zinc-100 px-2.5 py-0.5 text-xs font-medium text-zinc-600"
              >
                {genre}
              </span>
            ))}
          </div>
          {releaseDisplay ? (
            <p className="mt-3 text-xs uppercase tracking-[0.18em] text-emerald-500">Released {releaseDisplay}</p>
          ) : null}
        </section>
      ) : null}

      <section className="rounded-3xl border border-zinc-200 bg-white p-4 shadow-sm sm:p-6">
        <h3 className="text-sm font-semibold text-zinc-800">Your data</h3>
        <div className="mt-3 grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(16rem,100%),1fr))]">
          <div className="rounded-2xl border border-emerald-50 bg-emerald-50/80 p-4 shadow-inner [[data-theme=dark]_&]:border-emerald-900 [[data-theme=dark]_&]:bg-emerald-950/40">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-emerald-700 [[data-theme=dark]_&]:text-emerald-400">
              Library snapshot
            </h4>
            <dl className="mt-3 space-y-2 text-sm text-zinc-600">
              <div className="flex items-center justify-between">
                <dt>Status</dt>
                <dd className="font-medium text-zinc-900">{primaryEntry?.status ?? "—"}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt>Entries</dt>
                <dd className="font-medium text-zinc-900">{data.libraryItems.length}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt>Time to beat</dt>
                <dd className="font-medium text-zinc-900">{data.ttb.value != null ? `${data.ttb.value}h` : "-"}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt>Critic score</dt>
                <dd className="font-medium text-zinc-900">{criticSnapshotLabel}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt>TTB source</dt>
                <dd className="font-medium text-zinc-900">{data.ttb.sourceLabel ?? "-"}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt>You paid</dt>
                <dd className="font-medium text-zinc-900">{paid ? formatPaid(paid.amount, paid.currency) : "—"}</dd>
              </div>
              {steamPrice ? (
                <div className="flex items-center justify-between">
                  <dt>Steam price now</dt>
                  <dd className="font-medium text-zinc-900">{formatMoney(steamPrice.amount, steamPrice.currency)}</dd>
                </div>
              ) : null}
              <div className="flex items-center justify-between">
                <dt>Cost per hour</dt>
                <dd className="font-medium text-zinc-900">{valuePerHour ?? "—"}</dd>
              </div>
            </dl>
          </div>
          <div className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-inner">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Steam play history</h4>
            {steamStats ? (
              <dl className="mt-3 space-y-2 text-sm text-zinc-600">
                <div className="flex items-center justify-between">
                  <dt>Total playtime</dt>
                  <dd className="font-medium text-zinc-900">{steamStats.total}</dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt>Last 2 weeks</dt>
                  <dd className="font-medium text-zinc-900">{steamStats.recent}</dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt>Last played</dt>
                  <dd className="font-medium text-zinc-900">{steamStats.lastPlayed ?? "Not recorded"}</dd>
                </div>
                {currentPlayersLabel ? (
                  <div className="flex items-center justify-between">
                    <dt>Players now</dt>
                    <dd className="font-medium text-zinc-900">{currentPlayersLabel}</dd>
                  </div>
                ) : null}
              </dl>
            ) : (
              <p className="mt-2 text-sm text-zinc-500">
                Add your Steam ID in Settings to track recent playtime.
              </p>
            )}
          </div>
        </div>
      </section>

      <RawgNotice status={data.rawgStatus} hasSavedData={data.rawg != null} onRetry={retry} />

      <FinishPlanner identityId={identityId} remainingHours={remainingHours} />

      <nav
        className="rounded-2xl border border-zinc-200 bg-white p-1 shadow-sm"
        role="tablist"
        aria-label="Game detail sections"
      >
        <div className="flex flex-wrap gap-1">
          {TAB_CONFIG.map(({ key, label, description }) => {
            const selected = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                id={tabButtonId(key)}
                role="tab"
                aria-selected={selected}
                aria-controls={tabPanelId(key)}
                onClick={(event) => {
                  event.stopPropagation();
                  setTab(key);
                }}
                onKeyDown={(event) => event.stopPropagation()}
                className={clsx(
                  "flex-1 min-w-[6rem] rounded-xl px-3 py-2 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500",
                  selected ? "bg-emerald-600 text-white shadow-sm" : "text-zinc-600 hover:bg-emerald-50",
                )}
              >
                {label}
                <span className="sr-only">{description}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {activeTab === "media" ? (
        <section role="tabpanel" id={tabPanelId("media")} aria-labelledby={tabButtonId("media")}>
          <MediaTab backgroundImage={data.backgroundImage} screenshots={data.screenshots} movies={data.movies} />
        </section>
      ) : null}
      {activeTab === "overview" ? (
        <section role="tabpanel" id={tabPanelId("overview")} aria-labelledby={tabButtonId("overview")}>
          <OverviewTab data={data} />
        </section>
      ) : null}
      {activeTab === "stores" ? (
        <section role="tabpanel" id={tabPanelId("stores")} aria-labelledby={tabButtonId("stores")}>
          <StoresTab stores={data.stores} />
        </section>
      ) : null}
      {activeTab === "news" ? (
        <section role="tabpanel" id={tabPanelId("news")} aria-labelledby={tabButtonId("news")}>
          <NewsTab items={data.steamNews} />
        </section>
      ) : null}
      {activeTab === "achievements" ? (
        <section
          role="tabpanel"
          id={tabPanelId("achievements")}
          aria-labelledby={tabButtonId("achievements")}
        >
          <AchievementsTab data={data.steamAchievements} appid={appid} />
        </section>
      ) : null}
    </div>
  );
}
