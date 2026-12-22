import type { ReactNode } from "react";

/** Says why there is nothing here and what to do about it. */
export default function EmptyState({ title, text, children }: { title: string; text?: string; children?: ReactNode }) {
  return (
    <section className="empty-state">
      <h2 className="text-[1.375rem] font-bold leading-7">{title}</h2>
      {text ? <p className="max-w-md text-muted">{text}</p> : null}
      {children ? <div className="mt-3 flex flex-wrap justify-center gap-2">{children}</div> : null}
    </section>
  );
}
