import { memo, useEffect, useRef } from "react";
import clsx from "clsx";
import { formatHours } from "@tracker/core";
import GameCover from "@/components/GameCover";
import Icon from "@/ui/Icon";
import { formatLength, formatPlayed } from "@/utils/hours";
import { prefetchGameDetails } from "./detailsModule";
import { criticScores, hoursLeft, hoursToBeat, type GameGroup, type Row } from "./rows";

const PREFETCH_DELAY_MS = 200;

/** Height of the text under the cover, in rem. The grid needs it to place rows it has not rendered. */
export const CARD_TEXT_HEIGHT = 3.375;

/** The one thing worth knowing about a game at a glance. */
function describe(entry: Row, playingNow: boolean): string {
  if (playingNow) return "Playing now";
  if (entry.status === "Beaten" || entry.status === "Abandoned" || entry.status === "Wishlist") return entry.status;
  const left = hoursLeft(entry);
  if (left != null) return entry.playedMinutes ? `${formatHours(left)} left` : `${formatLength(left)} to beat`;
  if (entry.playedMinutes) return `${formatPlayed(entry.playedMinutes / 60)} played`;
  // A saved 0 counts as a length.
  return hoursToBeat(entry) === 0 ? `${formatLength(0)} to beat` : entry.status;
}

/** How much of a game is behind you. The hours next to it say the same in words. */
export function ProgressBar({ entry }: { entry: Row }) {
  const total = hoursToBeat(entry);
  if (!total) return null;
  return (
    <div className="progress" aria-hidden="true">
      <div style={{ width: `${Math.min(100, (entry.playedMinutes / 60 / total) * 100)}%` }} />
    </div>
  );
}

type GameCardProps = {
  group: GameGroup;
  open: boolean;
  playingNow: boolean;
  onOpen: (identityId: string) => void;
};

function GameCard({ group, open, playingNow, onOpen }: GameCardProps) {
  const { identity, identityId, best } = group;
  const prefetchTimer = useRef<number>();
  const title = identity?.title ?? "Untitled game";
  const { metacritic, openCritic } = criticScores(best);
  const score = metacritic ?? openCritic;
  const openCriticSource = identity?.criticScoreSource === "rawg" ? "RAWG" : "OpenCritic";
  const scoreSource = metacritic != null ? "Metacritic" : openCriticSource;

  const cancelPrefetch = () => window.clearTimeout(prefetchTimer.current);
  const schedulePrefetch = () => {
    cancelPrefetch();
    if (!open) prefetchTimer.current = window.setTimeout(() => prefetchGameDetails(identityId), PREFETCH_DELAY_MS);
  };
  useEffect(() => cancelPrefetch, []);

  return (
    <article
      className={clsx("game-card", open && "game-card--open")}
      onMouseEnter={schedulePrefetch}
      onMouseLeave={cancelPrefetch}
    >
      <div className="game-card__cover">
        <GameCover identity={identity} size="lg" className="!w-full !rounded-md" />
        {best.status === "Beaten" ? (
          <span className="game-card__done">
            <Icon name="check" size={16} />
          </span>
        ) : null}
      </div>
      <h3 className="text-sm font-semibold leading-[1.125rem]" title={title}>
        <button
          type="button"
          className="game-card__open block w-full truncate text-left"
          data-game={identityId}
          aria-expanded={open}
          onClick={() => onOpen(identityId)}
          onFocus={schedulePrefetch}
          onBlur={cancelPrefetch}
        >
          {title}
        </button>
      </h3>
      <p className="flex justify-between gap-2 text-[0.8125rem] leading-[1.0625rem] text-muted">
        <span className="truncate">{describe(best, playingNow)}</span>
        {score != null ? (
          <span>
            <span className="sr-only">{scoreSource} </span>
            {score}
          </span>
        ) : null}
      </p>
      {best.playedMinutes > 0 && hoursLeft(best) != null ? <ProgressBar entry={best} /> : null}
    </article>
  );
}

export default memo(GameCard);
