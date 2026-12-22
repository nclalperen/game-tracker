/** How many import reviews are on screen: none or one. */
let open = 0;
const waiting = new Set<() => void>();

/** Called when the import review comes on screen. The function it returns is for when it is left. */
export function openImportReview(): () => void {
  open++;
  return () => {
    open--;
    if (open) return;
    waiting.forEach((go) => go());
    waiting.clear();
  };
}

/**
 * True while the import review is on screen. What changes a value that the review shows should wait
 * with `await importReviewLeft()` until this is false, or the import stops because of it.
 */
export const isImportReviewOpen = (): boolean => open > 0;

export const importReviewLeft = (): Promise<void> => new Promise((resolve) => waiting.add(resolve));
