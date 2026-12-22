import KeyPrompt from "@/components/KeyPrompt";
import type { RawgStatus } from "./types";

const MESSAGES: Partial<Record<RawgStatus, string>> = {
  loading: "Looking for screenshots and a description…",
  off: "RAWG is turned off in Settings, so screenshots and descriptions are not loaded.",
  failed: "RAWG did not answer, so screenshots and descriptions may be missing.",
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
    <div role="status" className={message ? "flex flex-wrap items-center gap-3 text-sm text-zinc-600" : "sr-only"}>
      {message ? <p>{message}</p> : null}
      {message && status === "failed" ? (
        <button type="button" className="btn-ghost" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}
