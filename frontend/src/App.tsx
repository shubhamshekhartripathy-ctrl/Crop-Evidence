import { lazy, Suspense, useEffect, useState } from "react";
import DemoBanner from "./components/DemoBanner";
import Disclaimer from "./components/Disclaimer";
import ReportForm from "./components/ReportForm";
import ReportList from "./components/ReportList";
import StatusPill from "./components/StatusPill";
import WipePanel from "./components/WipePanel";
import EvidencePacket from "./components/EvidencePacket";
import { requestPersistentStorage } from "./db";
import { parsePath, onNavigate, type Route } from "./lib/router";
import { LOCALE_LABELS, useI18n, type Locale } from "./lib/i18n";

// Officer console is a separate chunk: it (and any map code it pulls in)
// never lands in the farmer's main bundle or the 650 KiB precache budget.
const OfficerShell = lazy(() =>
  import("./components/officer/OfficerShell").catch(() => ({
    // Offline reload: the chunk is excluded from the SW precache on
    // purpose (globIgnores) - render nothing instead of crashing React.
    default: () => <></>,
  })),
);

// Demo toolbar (phase 6): only mounts with ?demo=1, and only as its own
// chunk - workbox.globIgnores keeps it (and any Demo* css) out of the
// farmer's precache budget entirely (four-way isolation, D14 pattern).
const DemoToolbar = lazy(() =>
  import("./components/demo/DemoToolbar").catch(() => ({
    // Same offline-degradation rule as OfficerShell (see above).
    default: () => <></>,
  })),
);

export default function App() {
  const { t, locale, setLocale } = useI18n();
  const [tab, setTab] = useState<"form" | "list" | "data">("form");
  // One source of truth: location.pathname, re-derived on popstate AND on
  // our own navigate() events (pushState does not fire popstate).
  const [route, setRoute] = useState<Route>(() =>
    typeof window === "undefined" ? { name: "home" } : parsePath(window.location.pathname),
  );

  useEffect(() => {
    void requestPersistentStorage();
    return onNavigate(() => setRoute(parsePath(window.location.pathname)));
  }, []);

  const languageSelect = (
    <select
      aria-label="Language"
      className="min-h-11 rounded-md border border-gray-300 px-2 py-1 text-sm"
      value={locale}
      onChange={(e) => setLocale(e.target.value as Locale)}
    >
      {(Object.keys(LOCALE_LABELS) as Locale[]).map((l) => (
        <option key={l} value={l}>
          {LOCALE_LABELS[l]}
        </option>
      ))}
    </select>
  );

  // Officer console: its own shell (English-only, no farmer chrome).
  if (route.name === "officer") {
    return (
      <Suspense
        fallback={
          <p className="p-6 text-sm text-gray-600" data-testid="officer-loading">
            Loading…
          </p>
        }
      >
        <OfficerShell />
      </Suspense>
    );
  }

  // Packet route: minimal chrome (print hides the header) so the printed
  // page contains the packet only.
  if (route.name === "packet") {
    return (
      <div className="mx-auto flex min-h-dvh max-w-md flex-col bg-white">
        <header className="flex items-center justify-between gap-2 border-b border-gray-200 px-4 py-3">
          <h1 className="text-lg font-bold leading-tight text-teal-900">{t("app.title")}</h1>
          {languageSelect}
        </header>
        <main className="flex-1">
          <EvidencePacket reportId={route.id} />
        </main>
      </div>
    );
  }

  const demoOn =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("demo") === "1";

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col bg-white">
      <DemoBanner />
      <header className="flex items-center justify-between gap-2 border-b border-gray-200 px-4 py-3">
        <h1 className="text-lg font-bold leading-tight text-teal-900">{t("app.title")}</h1>
        {languageSelect}
      </header>

      <div className="flex gap-2 overflow-x-auto px-4 pt-3">
        {(["form", "list", "data"] as const).map((tabId) => (
          <button
            key={tabId}
            type="button"
            onClick={() => setTab(tabId)}
            className={`min-h-11 whitespace-nowrap rounded-full px-4 py-1.5 text-sm font-semibold ${
              tab === tabId ? "bg-teal-700 text-white" : "bg-gray-100 text-gray-700"
            }`}
          >
            {tabId === "form"
              ? t("nav.form")
              : tabId === "list"
                ? t("nav.list")
                : t("nav.data")}
          </button>
        ))}
      </div>

      <main className="flex-1 space-y-6 px-4 py-4">
        {tab === "form" && <Disclaimer />}
        {tab === "form" ? <ReportForm /> : tab === "list" ? <ReportList /> : <WipePanel />}
      </main>

      <footer className="sticky bottom-0 border-t border-gray-200 bg-white px-4 py-2">
        <StatusPill />
      </footer>

      {demoOn && (
        <Suspense fallback={null}>
          <DemoToolbar />
        </Suspense>
      )}
    </div>
  );
}
