import { useEffect, useId, useRef, type ReactNode } from "react";
import Icon from "@/ui/Icon";

/**
 * A dialog on top of the page. The browser's own <dialog> keeps the focus inside
 * and makes the page behind it inert; closing it returns the focus.
 */
export default function Modal({
  open,
  title,
  onClose,
  size = "medium",
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  /** "full" covers the screen and offers a way back instead of a close button. */
  size?: "small" | "medium" | "full";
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
      className={`modal modal--${size}`}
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
        <header className={size === "full" ? "px-1 pt-2" : "flex items-center justify-between gap-4 pl-5 pr-2 pt-3"}>
          <h2 id={titleId} className={size === "full" ? "sr-only" : "min-w-0 text-xl font-bold"}>
            {title}
          </h2>
          {size === "full" ? (
            <button type="button" className="btn-ghost btn-quiet !gap-1.5 !px-3" onClick={onClose}>
              <Icon name="back" size={22} />
              Back
            </button>
          ) : (
            <button type="button" className="btn-ghost btn-quiet btn-icon" aria-label="Close" onClick={onClose}>
              <Icon name="close" size={22} />
            </button>
          )}
        </header>
        <div className={size === "full" ? "px-4 pb-8 pt-2" : "px-5 pb-5 pt-3"}>{children}</div>
      </div>
    </dialog>
  );
}
