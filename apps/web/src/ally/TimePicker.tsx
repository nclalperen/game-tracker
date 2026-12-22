import { useCallback, useEffect, useId, useState } from "react";
import { DEFAULT_SITTING_MINUTES, formatMinutes, modalSessionMinutes } from "@tracker/core";
import { getSetting, recentSessions, setSetting } from "@/db";

export const TIME_OPTIONS = [30, 60, 120, 180];
const SETTING_KEY = "profile.availableMinutes";

const nearestOption = (minutes: number) =>
  TIME_OPTIONS.reduce((best, option) => (Math.abs(option - minutes) < Math.abs(best - minutes) ? option : best));

/**
 * How long the person has to play, remembered between visits. Until they say,
 * it follows the length of their recorded sessions, or an hour without any.
 */
export function useAvailableMinutes(): [number, (minutes: number) => void] {
  const [minutes, setMinutes] = useState(DEFAULT_SITTING_MINUTES);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const saved = await getSetting<number>(SETTING_KEY);
      const usual = typeof saved === "number" && saved > 0 ? saved : modalSessionMinutes(await recentSessions(10));
      if (!cancelled && usual > 0) setMinutes(nearestOption(usual));
    })().catch((error) => console.warn("Could not read the usual session length", error));
    return () => {
      cancelled = true;
    };
  }, []);

  const choose = useCallback((next: number) => {
    setMinutes(next);
    setSetting(SETTING_KEY, next).catch((error) => console.warn("Could not save the time available", error));
  }, []);

  return [minutes, choose];
}

export function TimePicker({ minutes, onChange }: { minutes: number; onChange: (minutes: number) => void }) {
  const labelId = useId();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span id={labelId} className="text-sm text-zinc-600">
        Time I have
      </span>
      <div
        role="group"
        aria-labelledby={labelId}
        className="flex gap-1 rounded-lg bg-zinc-200/70 p-1 dark:bg-zinc-800"
      >
        {TIME_OPTIONS.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={option === minutes}
            onClick={() => onChange(option)}
            className={`min-h-[40px] rounded-md px-4 text-sm font-semibold ${
              option === minutes
                ? "bg-white text-zinc-900 shadow-sm dark:!bg-zinc-600"
                : "text-zinc-600 hover:text-zinc-900"
            }`}
          >
            {formatMinutes(option)}
          </button>
        ))}
      </div>
    </div>
  );
}
