import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { formatHours, formatMinutes, pricePerHour, type LibraryItem, type Status } from "@tracker/core";
import { FinishPlan, loadPlans, useFinishPlan } from "@/ally/FinishPlan";
import { pickGame, withPlans } from "@/ally/playNext";
import { useAvailableMinutes } from "@/ally/TimePicker";
import GameCover from "@/components/GameCover";
import { db, type PlanRow, type SessionEntry } from "@/db";
import { useVendorFlag } from "@/state/vendorFlags";
import { showToast } from "@/ui/dialogs";
import Icon from "@/ui/Icon";
import { pickBest, reloadLibrary, STATUSES } from "@/ui/library/rows";
import { inferStore, STORE_NAMES } from "@/ui/library/store";
import { formatMoney } from "@/utils/currency";
import RawgNotice from "./RawgNotice";
import { About, Achievements, Media, News, Stores } from "./tabs";
import type { GameDetailsData } from "./types";
import { invalidateGameDetails, markGameDetailsOpened, useGameDetails } from "./useGameDetails";

export { invalidateGameDetails, prefetchGameDetails, resetSteamUserIdCache } from "./useGameDetails";

const SESSIONS_SHOWN = 3;

function formatDay(iso: string | null | undefined): string | null {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

function useSessions(identityId: string): SessionEntry[] {
  const [sessions, setSessions] = useState<SessionEntry[]>([]);
  useEffect(() => {
    let cancelled = false;
    setSessions([]);
    db.sessions
      .where("identityId")
      .equals(identityId)
      .sortBy("startedAt")
      .then((found) => !cancelled && setSessions(found.reverse().filter((session) => session.durationMs)))
      .catch((error) => console.warn("Could not read the play sessions", error));
    return () => {
      cancelled = true;
    };
  }, [identityId]);
  return sessions;
}

async function changeStatus(entry: LibraryItem, status: Status) {
  await db.library.update(entry.id, { status });
  invalidateGameDetails(entry.identityId);
  await reloadLibrary();
}

function Header({ data, entry }: { data: GameDetailsData; entry: LibraryItem | null }) {
  const { identity } = data;
  const store = entry ? inferStore({ ...entry, identity }) : null;
  return (
    <header className="flex gap-4">
      <GameCover identity={identity} size="lg" className="!w-28 flex-none !rounded-lg sm:!w-32" />
      <div className="flex min-w-0 flex-1 flex-col justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold leading-tight [overflow-wrap:anywhere] sm:text-[1.75rem]">
            {identity.title || "Untitled game"}
          </h2>
          <p className="mt-1 text-sm text-muted">{[identity.platform, store && `on ${STORE_NAMES[store]}`].filter(Boolean).join(", ")}</p>
        </div>
        {entry ? (
          <label className="flex flex-col gap-1 text-[0.8125rem] text-muted">
            Status
            <select
              className="select !text-base font-semibold !text-ink"
              value={entry.status}
              onChange={(event) =>
                void changeStatus(entry, event.target.value as Status).catch((error) => {
                  console.error("Could not change the status", error);
                  showToast("The status couldn't be saved. Try again.");
                })
              }
            >
              {STATUSES.map((status) => (
                <option key={status}>{status}</option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
    </header>
  );
}

function Progress({ total, playedHours, source }: { total: number; playedHours: number; source: string | null }) {
  const left = total - playedHours;
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-[1.0625rem] font-bold">
          {playedHours <= 0
            ? `${formatHours(total)} to beat`
            : left > 0
              ? `${formatHours(left)} left`
              : "Past the usual length"}
        </h3>
        <p className="text-sm text-muted">
          {playedHours > 0 ? `${formatHours(playedHours)} of ${formatHours(total)} played` : source && source !== "TTB" ? `From ${source}` : null}
        </p>
      </div>
      <div className="progress !h-2 !rounded" aria-hidden="true">
        <div style={{ width: `${Math.min(100, (playedHours / total) * 100)}%` }} />
      </div>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col justify-between gap-0.5 rounded-[0.625rem] bg-fill p-3">
      <dt className="text-[0.8125rem] text-muted">{label}</dt>
      <dd className="text-[1.375rem] font-bold leading-7">{children}</dd>
    </div>
  );
}

function Facts({ data, entry, onEdit }: { data: GameDetailsData; entry: LibraryItem | null; onEdit?: () => void }) {
  const price = entry?.price ?? null;
  const currency = entry?.currencyCode;
  const critic = data.criticSources.find((source) => source.value != null);
  const perHour = price && currency ? pricePerHour(price, data.ttb.value ?? undefined) : null;
  if (!critic && price == null) return null;
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-3">
      {critic ? <Fact label={critic.source}>{critic.value}</Fact> : null}
      {price != null ? (
        <Fact label="You paid">
          {price === 0 ? (
            "Free"
          ) : currency ? (
            formatMoney(price, currency)
          ) : (
            <span className="flex flex-col items-start text-[0.9375rem]">
              <span>{formatMoney(price)}</span>
              {onEdit ? (
                <button type="button" className="text-left underline" onClick={onEdit}>
                  Set currency
                </button>
              ) : null}
            </span>
          )}
        </Fact>
      ) : null}
      {perHour != null ? <Fact label="Per hour">{formatMoney(perHour, currency)}</Fact> : null}
    </dl>
  );
}

function Lines({ title, lines }: { title: string; lines: Array<[label: string, value: string | null | undefined]> }) {
  const known = lines.filter(([, value]) => value);
  if (!known.length) return null;
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-[1.0625rem] font-bold">{title}</h3>
      <dl>
        {known.map(([label, value], index) => (
          <div key={index} className="flex justify-between gap-4 py-0.5 text-[0.9375rem]">
            <dt>{label}</dt>
            <dd className="text-right text-muted">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** What came from the internet. A tab only exists when there is something in it. */
function OnlineDetails({ data }: { data: GameDetailsData }) {
  const baseId = useId();
  const [chosen, setChosen] = useState<string | null>(null);
  const { steamAchievements } = data;
  const tabs = [
    { key: "about", label: "About", show: data.rawg != null, content: <About data={data} /> },
    {
      key: "media",
      label: "Pictures",
      show: data.screenshots.length > 0 || data.movies.length > 0,
      content: <Media screenshots={data.screenshots} movies={data.movies} />,
    },
    { key: "stores", label: "Stores", show: data.stores.length > 0, content: <Stores stores={data.stores} /> },
    { key: "news", label: "News", show: data.steamNews.length > 0, content: <News items={data.steamNews} /> },
    {
      key: "achievements",
      label: "Achievements",
      show: Boolean(steamAchievements?.items.length),
      content: steamAchievements ? <Achievements data={steamAchievements} appid={data.identity.appid ?? null} /> : null,
    },
  ].filter((tab) => tab.show);
  const active = tabs.find((tab) => tab.key === chosen) ?? tabs[0];
  if (!active) return null;

  const moveFocus = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = tabs[(tabs.indexOf(active) + step + tabs.length) % tabs.length];
    setChosen(next.key);
    document.getElementById(`${baseId}-${next.key}`)?.focus();
  };

  return (
    <section>
      <div role="tablist" aria-label="More about this game" className="tabs" onKeyDown={moveFocus}>
        {tabs.map(({ key, label }) => (
          <button
            key={key}
            id={`${baseId}-${key}`}
            type="button"
            role="tab"
            aria-selected={key === active.key}
            aria-controls={`${baseId}-panel`}
            tabIndex={key === active.key ? 0 : -1}
            onClick={() => setChosen(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <div id={`${baseId}-panel`} role="tabpanel" aria-labelledby={`${baseId}-${active.key}`} className="pt-4">
        {active.content}
      </div>
    </section>
  );
}

export default function GameDetails({
  identityId,
  onEdit,
}: {
  identityId: string;
  /** Opens the editor for one library entry. Without it the details are read-only. */
  onEdit?: (entryId: string) => void;
}) {
  const rawgEnabled = useVendorFlag("rawg");
  const metacriticEnabled = useVendorFlag("metacritic");
  const { state, retry } = useGameDetails(identityId, { rawgEnabled, metacriticEnabled });
  const sessions = useSessions(identityId);
  const [minutes] = useAvailableMinutes();
  const [plans, setPlans] = useState<PlanRow[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadPlans().then((rows) => !cancelled && setPlans(rows));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (state.status === "ready") markGameDetailsOpened(identityId);
  }, [identityId, state.status]);

  const data = state.status === "ready" ? state.data : null;
  const entry = data?.libraryItems.length ? pickBest(data.libraryItems) : null;
  const total = data?.ttb.value ?? null;
  const playedMinutes = Math.max(
    data?.steamOwned?.playtimeForeverMin ?? 0,
    entry?.playtimeForeverMin ?? 0,
    sessions.reduce((sum, session) => sum + (session.durationMs ?? 0) / 60_000, 0),
  );
  const finished = entry?.status === "Beaten" || entry?.status === "Abandoned";
  // Rated the way Suggestions does it, so both pages plan the same time left.
  const game = data && entry && !finished ? { id: entry.id, title: data.identity.title, item: entry } : null;
  const pick = game
    ? pickGame(
        withPlans(
          {
            candidates: [{ id: game.id, status: game.item.status, hoursToBeat: total, playedMinutes }],
            gameById: new Map([[game.id, game]]),
          },
          plans ?? [],
        ),
        identityId,
        // Only the time left is used here, and that does not depend on the date.
        { now: 0, sittingMinutes: minutes },
      )
    : null;
  const plan = useFinishPlan({
    identityId,
    pick,
    sittingMinutes: minutes,
    plans: plans ?? [],
    onChange: (update) => setPlans((rows) => update(rows ?? [])),
  });

  if (state.status === "error") {
    return (
      <div className="flex flex-col items-start gap-4" role="alert">
        <h2 className="text-xl font-bold">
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
  if (!data) return <p role="status">Opening details…</p>;

  const { appid } = data.identity;
  const steamPrice = data.steamPrice;
  // Playtime only shows that a game was played once, not that it is on this computer.
  const installed = Boolean(entry?.installed || entry?.installDir || entry?.installPath);
  // Past its usual length a game has no time left to plan, unless a plan was already saved.
  const canPlan =
    Boolean(entry) && !finished && (plan.saved != null || (plan.preview.length > 0 && pick?.group !== "play-again"));

  return (
    <div className="flex flex-col gap-6">
      <Header data={data} entry={entry} />

      {appid || (onEdit && entry) ? (
        <div className="flex flex-wrap gap-2">
          {appid ? (
            <a href={`steam://${installed ? "run" : "install"}/${appid}`} className="btn flex-1">
              {installed ? <Icon name="play" size={16} /> : null}
              {installed ? "Play" : "Install"}
            </a>
          ) : null}
          {onEdit && entry ? (
            <button type="button" className="btn-ghost" onClick={() => onEdit(entry.id)}>
              <Icon name="edit" size={18} />
              Edit
            </button>
          ) : null}
          {appid ? (
            <a
              href={`https://store.steampowered.com/app/${appid}/`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-ghost"
            >
              Store page
            </a>
          ) : null}
        </div>
      ) : null}

      {total ? <Progress total={total} playedHours={playedMinutes / 60} source={data.ttb.sourceLabel} /> : null}
      <Facts data={data} entry={entry} onEdit={onEdit && entry ? () => onEdit(entry.id) : undefined} />

      {canPlan && entry ? (
        <div className="flex flex-col gap-3">
          <FinishPlan
            key={identityId}
            plan={plan}
            lengthKnown={total != null}
            onFinished={() => void changeStatus(entry, "Beaten").then(() => showToast("Marked as beaten."))}
          />
          {plans && !plan.saved ? (
            <button type="button" className="btn-ghost self-start" onClick={() => void plan.save()}>
              Use this plan
            </button>
          ) : null}
        </div>
      ) : null}

      <Lines
        title="Recent sessions"
        lines={sessions
          .slice(0, SESSIONS_SHOWN)
          .map((session) => [formatDay(session.startedAt) ?? "Unknown day", formatMinutes((session.durationMs ?? 0) / 60_000)])}
      />

      {onEdit && data.libraryItems.length > 1 ? (
        <section className="flex flex-col gap-1">
          <h3 className="text-[1.0625rem] font-bold">Your copies</h3>
          <ul>
            {data.libraryItems.map((copy, index) => (
              <li key={copy.id} className="flex items-center justify-between gap-3 text-[0.9375rem]">
                <span className="min-w-0">{[`Copy ${index + 1}`, copy.status, copy.services?.join(", ")].filter(Boolean).join(", ")}</span>
                <button type="button" className="btn-ghost btn-quiet" aria-label={`Edit copy ${index + 1}`} onClick={() => onEdit(copy.id)}>
                  Edit
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <Lines
        title="On Steam"
        lines={[
          [
            "Price now",
            steamPrice &&
              formatMoney(steamPrice.amount, steamPrice.currency) +
                (steamPrice.discountPercent ? `, ${steamPrice.discountPercent}% off` : ""),
          ],
          ["Last played", formatDay(data.steamRecent?.lastPlayedAtISO ?? data.steamOwned?.lastPlayedAtISO)],
          ["Playing right now", data.steamCurrentPlayers?.toLocaleString()],
        ]}
      />

      <OnlineDetails key={`online-${identityId}`} data={data} />
      <RawgNotice status={data.rawgStatus} hasSavedData={data.rawg != null} onRetry={retry} />
    </div>
  );
}
