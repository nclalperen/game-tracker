import { toggleTheme, useTheme } from "@/state/theme";
import Icon from "@/ui/Icon";

export default function ThemeToggle() {
  return (
    <button type="button" className="nav-item w-full" aria-pressed={useTheme() === "dark"} onClick={toggleTheme}>
      <Icon name="theme" />
      Dark theme
    </button>
  );
}
