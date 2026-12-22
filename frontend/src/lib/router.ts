/** Tiny pathname router — zero dependencies (approved Phase 3 decision).
 *
 * pushState does NOT fire `popstate`, so `navigate()` dispatches a
 * "crop:navigate" event directly; browser back/forward still arrives via
 * `popstate`. App subscribes to both and re-derives the route from
 * location.pathname — one source of truth, no route state drift.
 */
export type Route =
  | { name: "home" }
  | { name: "report" }
  | { name: "packet"; id: string }
  | { name: "officer" };

export function parsePath(pathname: string): Route {
  const m = /^\/packet\/([A-Za-z0-9-]+)$/.exec(pathname);
  if (m) return { name: "packet", id: m[1] };
  // Officer console is a product link (TopNav), not a hidden URL.
  if (/^\/officer\/?$/.test(pathname)) return { name: "officer" };
  // The report shell is the installed app (PWA start_url). "/" is the
  // public landing page; anything unrecognised falls through to it so a
  // stale bookmark never shows a blank screen.
  if (/^\/report\/?$/.test(pathname)) return { name: "report" };
  return { name: "home" };
}

export function navigate(path: string): void {
  window.history.pushState(null, "", path);
  // pushState is silent — notify listeners ourselves (see header comment).
  window.dispatchEvent(new Event("crop:navigate"));
}

export function onNavigate(fn: () => void): () => void {
  window.addEventListener("popstate", fn);
  window.addEventListener("crop:navigate", fn);
  return () => {
    window.removeEventListener("popstate", fn);
    window.removeEventListener("crop:navigate", fn);
  };
}
