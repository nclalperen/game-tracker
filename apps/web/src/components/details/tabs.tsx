import { useState } from "react";
import clsx from "clsx";
import type { RawgMovie, RawgScreenshot, RawgStoreInfo, SteamNewsItem } from "@/db";
import { getStoreInfo } from "@/data/storeMap";
import type { GameDetailsData } from "./types";

export function MediaTab({
  backgroundImage,
  screenshots,
  movies,
}: {
  backgroundImage: string | null;
  screenshots: RawgScreenshot[];
  movies: RawgMovie[];
}) {
  const [selectedShot, setSelectedShot] = useState(0);
  const hero = screenshots[selectedShot] ?? screenshots[0];

  return (
    <div className="space-y-4">
      {hero ? (
        <img
          src={hero.image}
          alt="Gameplay screenshot"
          className="w-full rounded-lg border border-zinc-200 object-cover"
        />
      ) : backgroundImage ? (
        <img
          src={backgroundImage}
          alt="Background artwork"
          className="w-full rounded-lg border border-zinc-200 object-cover"
        />
      ) : (
        <div className="flex h-56 items-center justify-center rounded-lg border border-dashed border-zinc-300 text-sm text-zinc-500">
          No media available.
        </div>
      )}

      {screenshots.length > 1 && (
        <div className="flex gap-2 overflow-x-auto pb-2">
          {screenshots.slice(0, 10).map((shot, index) => (
            <button
              key={shot.id}
              type="button"
              onClick={() => setSelectedShot(index)}
              className={clsx(
                "h-20 w-32 flex-shrink-0 overflow-hidden rounded border",
                selectedShot === index ? "border-emerald-600" : "border-transparent",
              )}
              aria-label={`Screenshot ${index + 1}`}
            >
              <img src={shot.image} alt="" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      )}

      {movies.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-zinc-700">Trailers</h3>
          {movies.slice(0, 3).map((movie) => {
            const source = movie.data?.max ?? movie.data?.["480"] ?? movie.preview;
            if (!source) return null;
            return (
              <video key={movie.id} controls className="w-full rounded-lg border border-zinc-200">
                <source src={source} />
                Your browser does not support embedded video.
              </video>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function OverviewTab({ data }: { data: GameDetailsData }) {
  const { sanitizedDescription, genres, developers, publishers, releaseDate, esrb, tags, rawg, criticSources } = data;
  const overviewHeadingId = "game-details-overview-heading";
  const descriptionBodyId = "game-details-description";
  const shortTags = tags.length ? tags.slice(0, 10) : [];
  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm sm:p-6">
        <h3 className="text-sm font-semibold text-zinc-800">Critic sources</h3>
        <div className="mt-3 flex flex-wrap gap-2">
          {criticSources.length ? (
            criticSources.map((score) => (
              <span
                key={score.source}
                className={clsx(
                  "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold",
                  score.value != null ? "bg-emerald-600/10 text-emerald-700" : "bg-zinc-100 text-zinc-400",
                )}
              >
                <span>{score.source}</span>
                <span className="font-semibold">{score.value != null ? score.value : "—"}</span>
              </span>
            ))
          ) : (
            <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-semibold text-zinc-400">
              No critic data yet
            </span>
          )}
        </div>
      </section>

      <section className="grid gap-3 sm:grid-cols-2">
        <div>
          <h4 className="text-xs font-semibold uppercase text-zinc-500">Genres</h4>
          <p className="text-sm text-zinc-700">{genres.length ? genres.join(", ") : "-"}</p>
        </div>
        <div>
          <h4 className="text-xs font-semibold uppercase text-zinc-500">Tags</h4>
          <p className="text-sm text-zinc-700">{shortTags.length ? shortTags.join(", ") : "-"}</p>
        </div>
        <div>
          <h4 className="text-xs font-semibold uppercase text-zinc-500">Developers</h4>
          <p className="text-sm text-zinc-700">{developers.length ? developers.join(", ") : "-"}</p>
        </div>
        <div>
          <h4 className="text-xs font-semibold uppercase text-zinc-500">Publishers</h4>
          <p className="text-sm text-zinc-700">{publishers.length ? publishers.join(", ") : "-"}</p>
        </div>
        <div>
          <h4 className="text-xs font-semibold uppercase text-zinc-500">Release Date</h4>
          <p className="text-sm text-zinc-700">{releaseDate ?? "-"}</p>
        </div>
        <div>
          <h4 className="text-xs font-semibold uppercase text-zinc-500">ESRB</h4>
          <p className="text-sm text-zinc-700">{esrb ?? "-"}</p>
        </div>
        <div>
          <h4 className="text-xs font-semibold uppercase text-zinc-500">RAWG Link</h4>
          {rawg?.slug ? (
            <a
              href={`https://rawg.io/games/${rawg.slug}`}
              target="_blank"
              rel="noopener"
              className="text-sm text-emerald-600 hover:underline"
            >
              Open on RAWG
            </a>
          ) : (
            <span className="text-sm text-zinc-700">-</span>
          )}
        </div>
      </section>

      <section aria-labelledby={overviewHeadingId}>
        <h3 id={overviewHeadingId} className="text-sm font-semibold text-zinc-700">
          Overview
        </h3>
        {sanitizedDescription ? (
          <div
            id={descriptionBodyId}
            className="prose prose-sm max-w-none text-zinc-700"
            dangerouslySetInnerHTML={{ __html: sanitizedDescription }}
          />
        ) : (
          <p id={descriptionBodyId} className="text-sm text-zinc-500">
            No description available.
          </p>
        )}
      </section>
    </div>
  );
}

export function StoresTab({ stores }: { stores: RawgStoreInfo[] }) {
  if (!stores.length) {
    return (
      <p className="rounded-2xl border border-dashed border-zinc-200 bg-white p-4 text-sm text-zinc-500">
        No store links available.
      </p>
    );
  }
  return (
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {stores.map((store) => {
        const info = getStoreInfo(store.id) ?? { name: store.name };
        const href = store.url ?? (store.domain ? `https://${store.domain}` : undefined);
        const badge = info.name?.slice(0, 2).toUpperCase();
        const iconText = (badge ?? "").trim();
        return (
          <a
            key={`${store.id}-${store.url ?? store.name}`}
            href={href}
            target="_blank"
            rel="noopener"
            title={info.name}
            className="group flex items-center justify-between gap-3 rounded-xl border border-emerald-100 bg-white px-3 py-2 text-sm font-medium text-emerald-700 shadow-sm transition hover:-translate-y-0.5 hover:border-emerald-200 hover:bg-emerald-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
          >
            <span className="flex items-center gap-2">
              <span className="grid h-7 w-7 place-items-center rounded-full bg-emerald-600/10 text-xs font-semibold text-emerald-700">
                {iconText || "?"}
              </span>
              <span>{info.name}</span>
            </span>
            {info?.name && info.name.toLowerCase().includes("steam") ? (
              <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-600">
                PC
              </span>
            ) : null}
          </a>
        );
      })}
    </div>
  );
}

export function NewsTab({ items }: { items: SteamNewsItem[] }) {
  if (!items.length) {
    return (
      <div className="rounded-2xl border border-zinc-200 bg-white p-4 text-sm text-zinc-500 shadow-inner">
        No recent Steam news for this game.
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {items.map((item) => {
        const date = item.date ? new Date(item.date * 1000) : null;
        const summary = item.contents
          ? item.contents.replace(/\[[^\]]*\]/g, "").replace(/<[^>]+>/g, "").slice(0, 240)
          : null;
        return (
          <article key={item.gid} className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
            <header className="flex flex-wrap items-baseline justify-between gap-2">
              <h4 className="text-sm font-semibold text-zinc-900">{item.title || "Steam update"}</h4>
              {date ? <span className="text-xs text-zinc-500">{date.toLocaleDateString()}</span> : null}
            </header>
            {summary ? (
              <p className="mt-2 text-sm text-zinc-600">{summary}{summary.length === 240 ? "..." : ""}</p>
            ) : null}
            <div className="mt-3">
              <a
                href={item.url}
                target="_blank"
                rel="noreferrer"
                className="text-sm font-medium text-emerald-600 hover:underline"
                onClick={(event) => event.stopPropagation()}
              >
                Read on Steam
              </a>
            </div>
          </article>
        );
      })}
    </div>
  );
}

export function AchievementsTab({ data, appid }: { data: GameDetailsData["steamAchievements"]; appid: number | null }) {
  if (!data) {
    return (
      <div className="rounded-2xl border border-zinc-200 bg-white p-4 text-sm text-zinc-500 shadow-inner">
        Connect your Steam account to track achievement progress.
      </div>
    );
  }
  if (!data.items.length) {
    return (
      <div className="rounded-2xl border border-zinc-200 bg-white p-4 text-sm text-zinc-500 shadow-inner">
        No achievements recorded yet. Launch the game to start tracking progress.
      </div>
    );
  }
  const progress = data.total > 0 ? Math.min(100, Math.round((data.unlocked / data.total) * 100)) : 0;
  const recent = data.items.slice(0, 8);
  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
        <div className="flex items-center justify-between">
          <div>
            <h4 className="text-sm font-semibold text-zinc-900">Achievements unlocked</h4>
            <p className="text-xs text-zinc-500">
              {data.unlocked} of {data.total} ({progress}%)
            </p>
          </div>
        </div>
        <div className="mt-3 h-2 rounded-full bg-zinc-200">
          <div
            className="h-2 rounded-full bg-emerald-500"
            style={{ width: `${progress}%` }}
            aria-label={`Unlocked ${data.unlocked} of ${data.total} achievements`}
          />
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {recent.map((item) => {
          const icon = item.icon || item.iconGray || null;
          const unlocked = item.achieved && item.unlockTime;
          const unlockDate = unlocked ? new Date((item.unlockTime ?? 0) * 1000) : null;
          return (
            <div
              key={item.apiName}
              className="flex items-start gap-3 rounded-2xl border border-zinc-200 bg-white p-3 shadow-sm"
            >
              {icon ? (
                <img src={icon} alt="" className="h-10 w-10 flex-shrink-0 rounded" loading="lazy" />
              ) : (
                <div className="h-10 w-10 flex-shrink-0 rounded bg-zinc-200" />
              )}
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-zinc-900">{item.displayName}</p>
                {item.description ? <p className="text-xs text-zinc-500">{item.description}</p> : null}
                <p className="mt-1 text-xs font-medium text-emerald-600">
                  {item.achieved
                    ? unlockDate
                      ? `Unlocked ${unlockDate.toLocaleDateString()}`
                      : "Unlocked"
                    : "Locked"}
                </p>
              </div>
            </div>
          );
        })}
      </div>
      {appid ? (
        <div className="rounded-2xl border border-emerald-100 bg-emerald-50/60 p-3 text-sm text-emerald-700">
          <a
            href={`https://steamcommunity.com/stats/${appid}/achievements/`}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold hover:underline"
          >
            View full achievement list on Steam
          </a>
        </div>
      ) : null}
    </div>
  );
}
