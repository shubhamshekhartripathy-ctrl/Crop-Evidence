import { lazy, Suspense, useState } from "react";
import {
  clearToken,
  getToken,
  type ReportListItem,
} from "../../lib/officerApi";
import OfficerDashboard from "./OfficerDashboard";
import OfficerLogin from "./OfficerLogin";
import { UI } from "./strings";

// The map - and leaflet with it - is its own chunk, loaded only when the
// Map tab opens (React.lazy + Suspense INSIDE the shell, guardrail 2):
// never in the farmer's main bundle, never in the 650 KiB precache.
const OfficerMap = lazy(() => import("./OfficerMap"));

type View = "table" | "map";

/**
 * `/officer` route shell: login gate -> Table | Map tabs. English-only, no
 * farmer chrome (tabs/status pill/language switch), loaded via React.lazy
 * from App.tsx so none of this is in the farmer's main bundle.
 */
export default function OfficerShell() {
  const [authed, setAuthed] = useState<boolean>(() => getToken() !== null);
  const [view, setView] = useState<View>("table");
  const [mapRows, setMapRows] = useState<ReportListItem[]>([]);

  if (!authed) {
    return (
      <div className="app-frame mx-auto min-h-dvh max-w-md bg-gray-50 px-4 py-8">
        <OfficerLogin onLogin={() => setAuthed(true)} />
      </div>
    );
  }

  const tabClass = (active: boolean) =>
    active
      ? "min-h-11 rounded-md bg-teal-700 px-4 py-1.5 text-sm font-semibold text-white"
      : "min-h-11 rounded-md border border-gray-400 bg-white px-4 py-1.5 text-sm font-semibold";

  return (
    <div className="app-frame mx-auto min-h-dvh max-w-6xl bg-gray-50">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-teal-800 bg-white px-4 py-3">
        <h1 className="text-lg font-bold text-teal-900">
          Crop Evidence — Officer Dashboard
        </h1>
        <nav
          className="flex gap-2"
          role="tablist"
          aria-label="Officer views"
          data-testid="officer-tabs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={view === "table"}
            onClick={() => setView("table")}
            className={tabClass(view === "table")}
            data-testid="tab-table"
          >
            {UI.tabTable}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "map"}
            onClick={() => setView("map")}
            className={tabClass(view === "map")}
            data-testid="tab-map"
          >
            {UI.tabMap}
          </button>
        </nav>
        <button
          type="button"
          onClick={() => {
            clearToken();
            setAuthed(false);
          }}
          className="min-h-11 rounded-md border border-gray-400 px-4 py-1.5 text-sm font-semibold"
          data-testid="officer-logout"
        >
          Log out
        </button>
      </header>
      <main className="p-4">
        {/* Dashboard stays mounted across tab switches so filters/detail
            survive; the map mounts only on demand (leaflet chunk). The
            shell owns the lazy import - dashboard just hands over rows. */}
        <div hidden={view !== "table"}>
          <OfficerDashboard onRowsChange={setMapRows} mapActive={view === "map"} />
        </div>
        {view === "map" && (
          <Suspense
            fallback={
              <p className="text-sm text-gray-600" data-testid="map-loading">
                Loading map…
              </p>
            }
          >
            <OfficerMap reports={mapRows} />
          </Suspense>
        )}
      </main>
    </div>
  );
}
