export const ALLY_LABEL = "my_library" as const;
export type AIProvider = "local" | "ally";

export type StepState = {
  status: "idle" | "pending" | "success" | "error";
  message?: string;
  error?: string;
};

export const IDLE: StepState = { status: "idle" };

// The AI modules are large, so each one loads the first time it is used.
export const loadAllyBridge = () => import("@/desktop/allyBridge");
export const loadLocalBridge = () => import("@/desktop/localLlmBridge");
export const loadAllyExport = () => import("@/ally/export");
export const loadAllySession = () => import("@/ally/session");
export const loadAllyLog = () => import("@/ally/log");
export const loadAllyRunbook = () => import("@/ally/runbook");

export const toError = (err: unknown): string => {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
};

export const formatIso = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString() : "Never";

export const renderStatusPill = (state: StepState) => {
  const base = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold";
  switch (state.status) {
    case "pending":
      return <span className={`${base} bg-amber-100 text-amber-700`}>Pending</span>;
    case "success":
      return <span className={`${base} bg-emerald-100 text-emerald-700`}>OK</span>;
    case "error":
      return <span className={`${base} bg-rose-100 text-rose-700`}>Error</span>;
    default:
      return <span className={`${base} bg-zinc-100 text-zinc-500`}>Idle</span>;
  }
};
