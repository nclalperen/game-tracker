import { formatHours } from "@tracker/core";
import { formatPlayed } from "@/utils/hours";
import GameCover from "@/components/GameCover";
import { ProgressBar } from "./GameCard";
import { hoursLeft, type GameGroup } from "./rows";

const MAX_GAMES = 5;

const lastPlayed = ({ best }: GameGroup) => Date.parse(best.lastPlayedAtISO ?? "") || 0;

/** The games you are in the middle of, most recent first. */
export default function PlayingNow({ groups, onOpen }: { groups: GameGroup[]; onOpen: (identityId: string) => void }) {
  const playing = groups
    .filter(({ best }) => best.status === "Playing")
    .sort((a, b) => lastPlayed(b) - lastPlayed(a))
    .slice(0, MAX_GAMES);
  if (!playing.length) return null;
  return (
    <section aria-labelledby="playing-now" className="flex flex-col gap-3">
      <h2 id="playing-now" className="text-lg font-bold">
        Playing now
      </h2>
      <ul className="playing-now">
        {playing.map(({ identityId, identity, best }) => {
          const left = hoursLeft(best);
          return (
            <li key={identityId} className="min-w-0">
              <button type="button" className="playing-now__game" onClick={() => onOpen(identityId)}>
                <GameCover identity={identity} size="xs" className="!w-12 flex-none" />
                <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <span className="truncate text-[0.9375rem] font-semibold">{identity?.title ?? "Untitled game"}</span>
                  <ProgressBar entry={best} />
                  <span className="text-[0.8125rem] text-muted">
                    {left != null ? `${formatHours(left)} left` : `${formatPlayed(best.playedMinutes / 60)} played`}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
