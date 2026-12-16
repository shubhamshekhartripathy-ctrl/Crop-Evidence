/** Tiny pathname router — zero dependencies (approved Phase 3 decision).
 *
 * pushState does NOT fire `popstate`, so `navigate()` dispatches a
 * "crop:navigate" event directly; browser back/forward still arrives via
 * `popstate`. App subscribes to both and re-derives the route from
 * location.pathname — one source of truth, no route state drift.
 */
export type Route = { name: "home" } | { name: "packet"; id: string };

export function parsePath(pathname: string): Route {
  const m = /^\/packet\/([A-Za-z0-9-]+)$/.exec(pathname);
  return m ? { name: "packet", id: m[1] } : { name: "home" };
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
