import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { currencyOptions } from "@/utils/currency";

export type Status = { tone: "ok" | "error" | "busy"; text: string };

const TONE_CLASSES: Record<Status["tone"], string> = {
  ok: "text-emerald-700 [[data-theme=dark]_&]:text-emerald-400",
  error: "text-rose-700 [[data-theme=dark]_&]:text-rose-400",
  busy: "text-zinc-600",
};

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "Something went wrong. Try again.";
}

export function StatusLine({ status }: { status: Status | null }) {
  if (!status) return null;
  return (
    <p role={status.tone === "error" ? "alert" : "status"} className={`text-sm ${TONE_CLASSES[status.tone]}`}>
      {status.text}
    </p>
  );
}

/** Runs one task at a time and keeps its result as an on-page message. */
export function useTask() {
  const [status, setStatus] = useState<Status | null>(null);
  const busy = status?.tone === "busy";
  const run = useCallback(async (busyText: string, task: () => Promise<string | null>) => {
    setStatus({ tone: "busy", text: busyText });
    try {
      const text = await task();
      setStatus(text ? { tone: "ok", text } : null);
    } catch (error) {
      console.error(busyText, error);
      setStatus({ tone: "error", text: errorText(error) });
    }
  }, []);
  return { status, busy, run };
}

export function SettingsCard({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="card space-y-4 !p-5" aria-label={title}>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">{title}</h2>
        {description ? <p className="text-sm text-zinc-600">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** A label and explanation on the left, its control on the right. */
export function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1 basis-64">
        <h3 className="text-sm font-semibold">{title}</h3>
        {description ? <p className="text-sm text-zinc-600">{description}</p> : null}
      </div>
      {children}
    </div>
  );
}

export function CheckRow({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-3 text-sm">
      <input
        type="checkbox"
        className="mt-0.5 h-4 w-4 flex-none"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        <span className="font-medium">{label}</span>
        {description ? <span className="block text-zinc-600">{description}</span> : null}
      </span>
    </label>
  );
}

export function CurrencySelect({
  label,
  value,
  placeholder = "Choose a currency",
  onChange,
}: {
  label: string;
  value: string | null;
  placeholder?: string;
  onChange: (code: string | null) => void;
}) {
  return (
    <label className="flex w-full max-w-xs flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <select className="select" value={value ?? ""} onChange={(event) => onChange(event.target.value || null)}>
        <option value="">{placeholder}</option>
        {currencyOptions(value).map((option) => (
          <option key={option.code} value={option.code}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A modal built on the browser's own dialog, which handles focus and Escape. */
export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  /** Called on Escape. Leave out when the user has to pick a button. */
  onClose?: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className="card !m-auto w-full max-w-xl space-y-4 !p-6 backdrop:bg-black/50"
      onCancel={(event) => {
        event.preventDefault();
        onClose?.();
      }}
    >
      <h2 className="text-xl font-semibold">{title}</h2>
      {children}
    </dialog>
  );
}
