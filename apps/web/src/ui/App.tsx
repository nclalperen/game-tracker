import { useEffect } from "react";
import { Outlet, NavLink } from "react-router-dom";
import { ensureSeed } from "@/utils/seed";
import EnrichmentHUD from "@/overlays/EnrichmentHUD";
import WishlistSyncHUD from "@/overlays/WishlistSyncHUD";
import ThemeToggle from "@/components/ThemeToggle";
import { initSessionBridge } from "@/desktop/sessionBridge";
import { isTauri } from "@/desktop/bridge";
import { startAllyAutomationLoop } from "@/ally/automation";
import { notifyLibraryChanged } from "@/ui/library/rows";

export default function App() {
  useEffect(() => {
    // On first launch the library page can read the database before the sample games are in it.
    void ensureSeed().then(notifyLibraryChanged);
    void initSessionBridge();
    let stopAutomation: (() => void) | undefined;
    if (isTauri) {
      const schedule = () => {
        if (typeof window === "undefined") return;
        const win = window as typeof window & {
          requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
        };
        const start = () => {
          stopAutomation = startAllyAutomationLoop();
        };
        if (typeof win.requestIdleCallback === "function") {
          win.requestIdleCallback(() => {
            start();
          });
        } else {
          setTimeout(() => {
            start();
          }, 0);
        }
      };
      schedule();
    }
    return () => {
      if (stopAutomation) {
        stopAutomation();
      }
    }
  }, []);

  return (
    <>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <EnrichmentHUD />
      <WishlistSyncHUD />
      <div className="mx-auto max-w-6xl p-4">
        <header className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <nav aria-label="Main" className="app-nav -mx-2 flex flex-wrap text-sm font-medium">
            <NavLink to="/" end>Library</NavLink>
            <NavLink to="/explore">Explore</NavLink>
            <NavLink to="/wishlist">Wishlist</NavLink>
            <NavLink to="/deals">Deals</NavLink>
            <NavLink to="/suggestions">Suggestions</NavLink>
            <NavLink to="/settings">Settings</NavLink>
          </nav>
          <ThemeToggle />
        </header>
        <main id="main" tabIndex={-1} className="outline-none">
          <Outlet />
        </main>
      </div>
    </>
  );
}

