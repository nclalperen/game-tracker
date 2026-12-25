import { useCallback, useSyncExternalStore } from "react";

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (listener: () => void) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", listener);
      return () => media.removeEventListener("change", listener);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}

/** Room for the side navigation. Narrower screens get the tab bar. */
export const HAS_SIDE_NAV = "(min-width: 1024px)";
/** Room for the open game beside the grid. Narrower screens show it full screen. */
export const HAS_DETAILS_PANE = "(min-width: 1240px)";
