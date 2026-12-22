import { useMemo, useState } from "react";
import { Link, NavLink, useLocation, useSearchParams } from "react-router-dom";
import Modal from "@/components/Modal";
import ThemeToggle from "@/components/ThemeToggle";
import Icon, { type IconName } from "./Icon";
import { countShelves, useLibrary } from "./library/rows";

type Destination = { to: string; label: string; icon: IconName };

const DESTINATIONS: Destination[] = [
  { to: "/", label: "Library", icon: "library" },
  { to: "/explore", label: "Explore", icon: "explore" },
  { to: "/wishlist", label: "Wishlist", icon: "wishlist" },
  { to: "/deals", label: "Deals", icon: "deals" },
  { to: "/suggestions", label: "Suggestions", icon: "suggestions" },
  { to: "/settings", label: "Settings", icon: "settings" },
];
const TAB_COUNT = 4;

/** The library's shelves: every game, then one shelf per status. */
export function useShelves() {
  const { rows } = useLibrary();
  const [params] = useSearchParams();
  const onLibrary = useLocation().pathname === "/";
  const counts = useMemo(() => countShelves(rows), [rows]);
  const current = params.get("shelf");
  return counts.map(({ status, count }) => ({
    label: status ?? "All games",
    count,
    to: status ? `/?shelf=${status}` : "/",
    current: onLibrary && current === status,
  }));
}

export function SideNavigation() {
  const shelves = useShelves();
  return (
    <aside className="side-nav">
      <p className="px-3 text-lg font-bold">Game Tracker</p>
      <nav aria-label="Main" className="flex flex-col gap-0.5">
        {DESTINATIONS.map(({ to, label, icon }) => (
          <NavLink key={to} to={to} end={to === "/"} className="nav-item">
            <Icon name={icon} />
            {label}
          </NavLink>
        ))}
      </nav>
      <nav aria-labelledby="shelves-heading" className="flex flex-col gap-0.5">
        <h2 id="shelves-heading" className="mb-1.5 px-3 text-[0.8125rem] font-semibold text-muted">
          Shelves
        </h2>
        {shelves.map(({ label, count, to, current }) => (
          <Link key={to} to={to} aria-current={current ? "page" : undefined} className="shelf-link">
            <span>{label}</span>
            <span className="tabular-nums text-muted">{count.toLocaleString()}</span>
          </Link>
        ))}
      </nav>
      <div className="mt-auto">
        <ThemeToggle />
      </div>
    </aside>
  );
}

export function TabBar() {
  const [moreOpen, setMoreOpen] = useState(false);
  const { pathname } = useLocation();
  const more = DESTINATIONS.slice(TAB_COUNT);
  return (
    <>
      <nav aria-label="Main" className="tab-bar">
        {DESTINATIONS.slice(0, TAB_COUNT).map(({ to, label, icon }) => (
          <NavLink key={to} to={to} end={to === "/"}>
            <Icon name={icon} size={22} />
            {label}
          </NavLink>
        ))}
        <button
          type="button"
          aria-haspopup="dialog"
          data-current={more.some(({ to }) => to === pathname) || undefined}
          onClick={() => setMoreOpen(true)}
        >
          <Icon name="more" size={22} />
          More
        </button>
      </nav>
      <Modal open={moreOpen} title="More" onClose={() => setMoreOpen(false)}>
        <div className="flex flex-col gap-0.5">
          {more.map(({ to, label, icon }) => (
            <NavLink key={to} to={to} className="nav-item" onClick={() => setMoreOpen(false)}>
              <Icon name={icon} />
              {label}
            </NavLink>
          ))}
          <ThemeToggle />
        </div>
      </Modal>
    </>
  );
}
