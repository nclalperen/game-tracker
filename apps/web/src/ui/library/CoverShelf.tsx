import { useCallback, useRef, useState } from "react";
import CardGrid, { type CardGridHandle } from "./CardGrid";
import GameCard, { CARD_TEXT_HEIGHT } from "./GameCard";
import LetterRail, { letterOf } from "./LetterRail";
import type { GameGroup } from "./rows";

const keyOf = (group: GameGroup) => group.identityId;

/** The covers, with a letter rail beside them when they are sorted by title. */
export default function CoverShelf({
  groups,
  openId,
  nowPlaying,
  showLetters,
  onOpen,
}: {
  groups: GameGroup[];
  openId: string | null;
  /** Steam app that is running right now. */
  nowPlaying: number | null;
  showLetters: boolean;
  onOpen: (identityId: string) => void;
}) {
  const grid = useRef<CardGridHandle>(null);
  const [topRow, setTopRow] = useState({ first: 0, last: 0 });
  const [jumpedTo, setJumpedTo] = useState(-1);
  const showTopRow = useCallback((first: number, last: number) => setTopRow({ first, last }), []);
  const jump = useCallback((index: number) => {
    setJumpedTo(index);
    grid.current?.scrollToItem(index);
  }, []);
  // A letter can start halfway along a row. After a jump there, that letter is the current one.
  const currentIndex = jumpedTo >= topRow.first && jumpedTo <= topRow.last ? jumpedTo : topRow.first;

  return (
    <div className="flex gap-3">
      {showLetters ? <LetterRail groups={groups} current={letterOf(groups[currentIndex])} onJump={jump} /> : null}
      <div className="min-w-0 flex-1">
        <CardGrid
          handle={grid}
          items={groups}
          getKey={keyOf}
          textHeight={CARD_TEXT_HEIGHT}
          activeKey={openId}
          onTopRowChange={showTopRow}
          label="Games"
          renderCard={(group) => (
            <GameCard
              group={group}
              open={openId === group.identityId}
              playingNow={nowPlaying != null && group.identity?.appid === nowPlaying}
              onOpen={onOpen}
            />
          )}
        />
      </div>
    </div>
  );
}
