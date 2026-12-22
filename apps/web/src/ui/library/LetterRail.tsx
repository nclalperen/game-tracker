import type { KeyboardEvent } from "react";
import type { GameGroup } from "./rows";

const LETTERS = [..."#ABCDEFGHIJKLMNOPQRSTUVWXYZ"];

/** The rail letter for a title. Accents don't count, and "#" holds everything outside A to Z. */
export function letterOf(group: GameGroup | undefined): string {
  const first = (group?.identity?.title ?? "").trim().normalize("NFD").charAt(0).toUpperCase();
  return first >= "A" && first <= "Z" ? first : "#";
}

/** Jumps to a letter. One Tab stop; the arrow keys move between letters. */
export default function LetterRail({
  groups,
  current,
  onJump,
}: {
  groups: GameGroup[];
  current: string;
  onJump: (index: number) => void;
}) {
  const firstIndex = new Map<string, number>();
  groups.forEach((group, index) => {
    const letter = letterOf(group);
    if (!firstIndex.has(letter)) firstIndex.set(letter, index);
  });

  const moveFocus = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(at + step + buttons.length) % buttons.length]?.focus();
  };

  return (
    <nav aria-label="Jump to letter" className="letter-rail" onKeyDown={moveFocus}>
      {LETTERS.map((letter) => {
        const index = firstIndex.get(letter);
        return (
          <button
            key={letter}
            type="button"
            tabIndex={letter === current ? 0 : -1}
            aria-current={letter === current ? "true" : undefined}
            aria-label={letter === "#" ? "Numbers and symbols" : undefined}
            disabled={index == null}
            onClick={() => index != null && onJump(index)}
          >
            {letter}
          </button>
        );
      })}
    </nav>
  );
}
