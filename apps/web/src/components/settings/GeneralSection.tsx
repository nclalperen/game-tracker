import { useState } from "react";
import { setTheme, useTheme, type ThemeName } from "@/state/theme";
import { CheckRow, SettingsCard } from "./ui";

const THEMES: Array<{ value: ThemeName; label: string }> = [
  { value: "light", label: "Day" },
  { value: "dark", label: "Night" },
];

export default function GeneralSection() {
  const theme = useTheme();
  const [covers, setCovers] = useState(() => localStorage.getItem("covers_enabled") !== "0");

  return (
    <SettingsCard title="Appearance" description="Saved on this device.">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Theme">
        {THEMES.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            className={theme === value ? "btn" : "btn-ghost"}
            aria-pressed={theme === value}
            onClick={() => setTheme(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <CheckRow
        label="Show game covers"
        checked={covers}
        onChange={(checked) => {
          setCovers(checked);
          localStorage.setItem("covers_enabled", checked ? "1" : "0");
        }}
      />
    </SettingsCard>
  );
}
