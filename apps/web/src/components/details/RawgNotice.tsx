import { Link } from "react-router-dom";
import KeyPrompt from "@/components/KeyPrompt";
import type { RawgStatus } from "./types";

const MESSAGES: Partial<Record<RawgStatus, string>> = {
  loading: "Looking for a description and pictures…",
  off: "RAWG is turned off, so there is no description and there are no pictures.",
  failed: "RAWG did not answer, so the description and pictures may be missing.",
};

/** Says why online details are missing, without getting in the way of local data. */
export default function RawgNotice({
  status,
  hasSavedData,
  onRetry,
}: {
  status: RawgStatus;
  hasSavedData: boolean;
  onRetry: () => void;
}) {
  if (status === "needs-key" && !hasSavedData) {
    return (
      <KeyPrompt
        provider="rawg"
        title="Add screenshots and a description"
        description="They come from RAWG, which needs a free key. Your own data works without it."
        onSaved={onRetry}
      />
    );
  }
  // Shown beside saved data too: the key looks fine in Settings, so nothing else would say it.
  if (status === "key-refused") {
    return (
      <KeyPrompt
        provider="rawg"
        refused
        description="Screenshots and descriptions come from RAWG. Your own data works without it."
        onSaved={onRetry}
      />
    );
  }
  const message = hasSavedData ? null : MESSAGES[status];
  return (
    <div role="status" className={message ? "flex items-center gap-3 rounded-[0.625rem] bg-fill px-3.5 py-2 text-sm" : "sr-only"}>
      {message ? <p className="flex-1 py-1.5">{message}</p> : null}
      {message && status === "failed" ? (
        <button type="button" className="min-h-11 whitespace-nowrap font-bold underline" onClick={onRetry}>
          Try again
        </button>
      ) : null}
      {message && status === "off" ? (
        <Link to="/settings" className="inline-flex min-h-11 items-center whitespace-nowrap font-bold underline">
          Settings
        </Link>
      ) : null}
    </div>
  );
}
