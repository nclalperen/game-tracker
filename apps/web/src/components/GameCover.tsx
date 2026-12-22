import { useEffect, useMemo, useState } from "react";
import type { Identity } from "@tracker/core";
import { ensureRawgDetail } from "@/data/rawgCache";

/** Addresses that already failed, so a cover that scrolls back into view does not ask again. */
const failedUrls = new Set<string>();

type Size = "xs" | "sm" | "md" | "lg";

const WIDTHS: Record<Size, string> = {
  xs: "w-14",
  sm: "w-16",
  md: "w-20",
  lg: "w-24",
};

/** Covers show unless the person turned them off in Settings. A missing setting means on. */
export function areCoversEnabled(): boolean {
  try {
    return localStorage.getItem("covers_enabled") !== "0";
  } catch {
    return true;
  }
}

function coverUrls(appid?: number | null, igdbCoverId?: string | null, rawgImage?: string | null): string[] {
  const urls: string[] = [];
  if (appid) {
    // Portrait library art (2:3) first, then the wide header as a backup.
    urls.push(
      `https://cdn.akamai.steamstatic.com/steam/apps/${appid}/library_600x900.jpg`,
      `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900.jpg`,
      `https://cdn.akamai.steamstatic.com/steam/apps/${appid}/header.jpg`,
      `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/header.jpg`,
      `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/capsule_616x353.jpg`,
      `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/capsule_616x353.jpg`,
    );
  }
  if (rawgImage) urls.push(rawgImage);
  if (igdbCoverId) urls.push(`https://images.igdb.com/igdb/image/upload/t_cover_big/${igdbCoverId}.jpg`);
  return urls;
}

/**
 * Portrait (2:3) cover. Tries Steam, then RAWG artwork, then IGDB, and shows the
 * game's title on a plain tile when there is no picture to show.
 */
export default function GameCover({
  identity,
  className = "",
  alt = "",
  size = "sm",
}: {
  identity?: Identity;
  className?: string;
  alt?: string;
  size?: Size;
}) {
  const enabled = areCoversEnabled();
  const title = identity?.title ?? "";
  const appid = identity?.appid;
  const igdbCoverId = identity?.igdbCoverId;

  const [rawgImage, setRawgImage] = useState<string | null>(null);
  const [failures, setFailures] = useState(0);

  useEffect(() => {
    setRawgImage(null);
    if (!enabled || !title || appid || igdbCoverId) return;
    let cancelled = false;
    ensureRawgDetail(title)
      .then((detail) => {
        if (!cancelled && detail?.backgroundImage) setRawgImage(detail.backgroundImage);
      })
      .catch(() => {
        /* The title tile stays in place. */
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, title, appid, igdbCoverId]);

  // Try again after the connection comes back.
  useEffect(() => {
    const retry = () => {
      failedUrls.clear();
      setFailures(0);
    };
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, []);

  const src = useMemo(
    () => (enabled ? coverUrls(appid, igdbCoverId, rawgImage).find((url) => !failedUrls.has(url)) : undefined),
    // `failures` is listed because failedUrls changes without React knowing.
    [enabled, appid, igdbCoverId, rawgImage, failures],
  );

  const frame = `relative aspect-[2/3] overflow-hidden rounded ${WIDTHS[size]} ${className}`;

  if (!src) {
    return (
      <div className={`${frame} flex items-end bg-zinc-600 p-2 text-white`} role="img" aria-label={`${title || "Game"}, no cover`}>
        <span className={`line-clamp-4 break-words font-semibold leading-tight ${size === "lg" ? "text-base" : "text-xs"}`} aria-hidden="true">
          {/* The smallest covers have room for one letter, next to a title that says the rest. */}
          {size === "xs" ? title.charAt(0) : title}
        </span>
      </div>
    );
  }

  return (
    <div className={frame}>
      <img
        src={src}
        alt={alt || `${title || "Game"} cover`}
        className="absolute inset-0 h-full w-full object-cover"
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => {
          failedUrls.add(src);
          setFailures((count) => count + 1);
        }}
      />
    </div>
  );
}
