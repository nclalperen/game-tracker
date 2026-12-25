import { useState } from "react";
import { getStoreInfo } from "@/data/storeMap";
import type { RawgMovie, RawgScreenshot, RawgStoreInfo, SteamNewsItem } from "@/db";
import type { GameDetailsData, SteamAchievementsView } from "./types";

const NEWS_LENGTH = 240;

function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-6 items-center font-semibold underline">
      {children}
    </a>
  );
}

export function About({ data }: { data: GameDetailsData }) {
  const facts = [
    ["Genres", data.genres.join(", ")],
    ["Developer", data.developers.join(", ")],
    ["Publisher", data.publishers.join(", ")],
    ["Released", data.releaseDate],
    ["Age rating", data.esrb],
    ["Tags", data.tags.slice(0, 10).join(", ")],
  ].filter(([, value]) => value);
  return (
    <div className="flex flex-col gap-4 text-[0.9375rem] leading-relaxed">
      {data.sanitizedDescription ? (
        <div className="max-w-[65ch]" dangerouslySetInnerHTML={{ __html: data.sanitizedDescription }} />
      ) : null}
      <dl className="flex flex-col gap-1">
        {facts.map(([label, value]) => (
          <div key={label} className="flex gap-4">
            <dt className="w-24 flex-none text-muted">{label}</dt>
            <dd className="min-w-0">{value}</dd>
          </div>
        ))}
      </dl>
      {data.rawg?.slug ? (
        <p>
          <ExternalLink href={`https://rawg.io/games/${data.rawg.slug}`}>Open on RAWG</ExternalLink>
        </p>
      ) : null}
    </div>
  );
}

export function Media({ screenshots, movies }: { screenshots: RawgScreenshot[]; movies: RawgMovie[] }) {
  const [selected, setSelected] = useState(0);
  const shot = screenshots[selected] ?? screenshots[0];
  return (
    <div className="flex flex-col gap-3">
      {shot ? <img src={shot.image} alt={`Screenshot ${selected + 1}`} className="w-full rounded-lg" /> : null}
      {screenshots.length > 1 ? (
        <div className="flex gap-2 overflow-x-auto p-1">
          {screenshots.slice(0, 10).map(({ id, image }, index) => (
            <button
              key={id}
              type="button"
              aria-pressed={index === selected}
              aria-label={`Show screenshot ${index + 1}`}
              className={`h-16 w-28 flex-none overflow-hidden rounded-md ${index === selected ? "ring-2 ring-accent" : ""}`}
              onClick={() => setSelected(index)}
            >
              <img src={image} alt="" loading="lazy" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      ) : null}
      {movies.slice(0, 3).map((movie) => {
        const source = movie.data?.max ?? movie.data?.["480"] ?? movie.preview;
        return source ? <video key={movie.id} controls src={source} aria-label="Trailer" className="w-full rounded-lg" /> : null;
      })}
    </div>
  );
}

export function Stores({ stores }: { stores: RawgStoreInfo[] }) {
  return (
    <ul className="flex flex-wrap gap-2">
      {stores.map((store) => {
        const href = store.url ?? (store.domain ? `https://${store.domain}` : null);
        const name = getStoreInfo(store.id)?.name ?? store.name;
        return (
          <li key={`${store.id}-${href ?? store.name}`}>
            {href ? (
              <a href={href} target="_blank" rel="noopener noreferrer" className="btn-ghost">
                {name}
              </a>
            ) : (
              // Without an address it is only a name, so it doesn't look like something to press.
              <a className="btn-ghost cursor-default !border-dashed !bg-transparent !text-muted">{name}</a>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function News({ items }: { items: SteamNewsItem[] }) {
  return (
    <ul className="flex flex-col gap-5">
      {items.map((item) => {
        const text = item.contents?.replace(/\[[^\]]*\]/g, "").replace(/<[^>]+>/g, "") ?? "";
        return (
          <li key={item.gid} className="flex flex-col gap-1 text-[0.9375rem]">
            <h4 className="font-semibold">{item.title || "Steam update"}</h4>
            {item.date ? <p className="text-sm text-muted">{new Date(item.date * 1000).toLocaleDateString()}</p> : null}
            {text ? <p>{text.length > NEWS_LENGTH ? `${text.slice(0, NEWS_LENGTH)}…` : text}</p> : null}
            <p>
              <ExternalLink href={item.url}>Read on Steam</ExternalLink>
            </p>
          </li>
        );
      })}
    </ul>
  );
}

export function Achievements({ data, appid }: { data: SteamAchievementsView; appid: number | null }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="font-semibold">
        {data.unlocked} of {data.total} unlocked
      </p>
      <div className="progress !h-2 !rounded" aria-hidden="true">
        <div style={{ width: `${data.total ? (data.unlocked / data.total) * 100 : 0}%` }} />
      </div>
      <ul className="flex flex-col gap-3">
        {data.items.slice(0, 8).map((item) => {
          const icon = item.icon || item.iconGray;
          return (
            <li key={item.apiName} className="flex gap-3">
              {icon ? (
                <img src={icon} alt="" loading="lazy" className="h-10 w-10 flex-none rounded" />
              ) : (
                <span className="h-10 w-10 flex-none rounded bg-fill" />
              )}
              <div className="min-w-0 text-sm">
                <p className="font-semibold">{item.displayName}</p>
                {item.description ? <p>{item.description}</p> : null}
                <p className="text-muted">{item.achieved ? "Unlocked" : "Locked"}</p>
              </div>
            </li>
          );
        })}
      </ul>
      {appid ? (
        <p>
          <ExternalLink href={`https://steamcommunity.com/stats/${appid}/achievements/`}>See all on Steam</ExternalLink>
        </p>
      ) : null}
    </div>
  );
}
