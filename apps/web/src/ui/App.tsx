import { useEffect } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { ensureSeed } from "@/utils/seed";
import EnrichmentHUD from "@/overlays/EnrichmentHUD";
import WishlistSyncHUD from "@/overlays/WishlistSyncHUD";
import { initSessionBridge } from "@/desktop/sessionBridge";
import { isTauri } from "@/desktop/bridge";
import { startAllyAutomationLoop } from "@/ally/automation";
import { openLinksInBrowser } from "@/desktop/externalLinks";
import { DialogHost } from "@/ui/dialogs";
import { LIBRARY_CHANGED, reloadLibrary } from "@/ui/library/rows";
import { SideNavigation, TabBar } from "@/ui/Navigation";
import { HAS_SIDE_NAV, useMediaQuery } from "@/ui/useMediaQuery";

export default function App() {
  const hasSideNav = useMediaQuery(HAS_SIDE_NAV);
  const { pathname } = useLocation();
  const onLibrary = pathname === "/";

  // Other pages can change the library too, so it is read again on every page change.
  useEffect(() => {
    void ensureSeed().then(reloadLibrary);
  }, [pathname]);

  // The sample games, for one, are added and removed without leaving the page.
  useEffect(() => {
    const reload = () => void reloadLibrary();
    window.addEventListener(LIBRARY_CHANGED, reload);
    return () => window.removeEventListener(LIBRARY_CHANGED, reload);
  }, []);

  useEffect(() => {
    void initSessionBridge();
    let stopAutomation: (() => void) | undefined;
    let stopLinks: (() => void) | undefined;
    if (isTauri) {
      stopLinks = openLinksInBrowser();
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
      stopLinks?.();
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
      <div className="app-shell">
        {hasSideNav ? <SideNavigation /> : null}
        {/* The library uses the full width. Other pages keep a readable measure. */}
        <main id="main" tabIndex={-1} className={onLibrary ? "app-main" : "app-main app-main--page"}>
          <Outlet />
        </main>
        {hasSideNav ? null : <TabBar />}
      </div>
      <DialogHost />
    </>
  );
}

