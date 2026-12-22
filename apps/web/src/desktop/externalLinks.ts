import { call } from "./call";

/**
 * The desktop window ignores links that ask for a new tab, so hand them to the
 * system's browser. Listens before the page's own handlers, because some of
 * those stop a click from travelling further.
 */
export function openLinksInBrowser(): () => void {
  const onClick = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[target="_blank"]') : null;
    if (!link || !/^https?:$/.test(link.protocol)) return;
    event.preventDefault();
    call("open_link_cmd", { url: link.href }).catch((error) => console.error("Could not open the link", error));
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}
