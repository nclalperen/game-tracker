import { useEffect, useId, useRef, type ReactNode } from "react";

/**
 * A dialog on top of the page. The browser's own <dialog> keeps the focus inside
 * and makes the page behind it inert; closing it returns the focus.
 */
export default function Modal({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const opener = document.activeElement;
    const overflow = document.documentElement.style.overflow;
    dialog.showModal();
    document.documentElement.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.documentElement.style.overflow = overflow;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby={titleId}
      onCancel={(event) => {
        // A file picker inside the dialog also sends "cancel".
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onClose={(event) => {
        // Chrome closes the dialog on a second Escape without sending "cancel".
        if (event.target === event.currentTarget && !event.currentTarget.open) onClose();
      }}
      onMouseDown={(event) => {
        // The second press of a double click was meant for what stood there before.
        if (event.target === event.currentTarget && event.detail <= 1) onClose();
      }}
    >
      <div className="modal__panel">
        <header className="flex items-center justify-between gap-4 border-b border-[color:var(--color-border)] p-4">
          <h2 id={titleId} className="min-w-0 text-lg font-semibold">
            {title}
          </h2>
          <button type="button" className="btn-ghost" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="p-4">{children}</div>
      </div>
    </dialog>
  );
}
