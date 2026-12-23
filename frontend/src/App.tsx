import { lazy, Suspense, useEffect, useState } from "react";
import DemoBanner from "./components/DemoBanner";
import Disclaimer from "./components/Disclaimer";
import ReportForm from "./components/ReportForm";
import ReportList from "./components/ReportList";
import StatusPill from "./components/StatusPill";
import WipePanel from "./components/WipePanel";
import EvidencePacket from "./components/EvidencePacket";
import SiteFooter from "./components/shell/SiteFooter";
import ToastHost from "./components/shell/ToastHost";
import TopNav from "./components/shell/TopNav";
import { requestPersistentStorage } from "./db";
import { startWatch, stopWatch } from "./lib/geo";
import UnsentBanner from "./components/UnsentBanner";
import { useI18n } from "./lib/i18n";
import { parsePath, navigate, onNavigate, type Route } from "./lib/router";

// Officer console is a separate chunk: it (and any map code it pulls in)
// never lands in the farmer's main bundle or the 650 KiB precache budget.
const OfficerShell = lazy(() =>
  import("./components/officer/OfficerShell").catch(() => ({
    default: () => <></>,
  })),
);

// Demo toolbar (phase 6): only mounts with ?demo=1, and only as its own
// chunk - workbox.globIgnores keeps it out of the farmer precache.
const DemoToolbar = lazy(() =>
  import("./components/demo/DemoToolbar").catch(() => ({
    default: () => <></>,
  })),
);

// Public landing page (Tier 1). Own chunk, excluded from the precache
// (globIgnores: Landing*). The installed PWA opens /report, not this page.
const LandingPage = lazy(() =>
  import("./components/landing/LandingPage").catch(() => ({
    default: LandingUnavailable,
  })),
);

function LandingUnavailable() {
  const { t } = useI18n();
  return (
    <div className="p-6">
      <p className="text-sm text-gray-700">{t("landing.unavailable")}</p>
      <button
        type="button"
        data-testid="landing-fallback"
        onClick={() => navigate("/report")}
        className="mt-3 min-h-11 rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white"
      >
        {t("nav.report")}
      </button>
    </div>
  );
}

export default function App() {
  const { t } = useI18n();
  const [tab, setTab] = useState<"form" | "list" | "data">("form");
  const [route, setRoute] = useState<Route>(() =>
    typeof window === "undefined" ? { name: "home" } : parsePath(window.location.pathname),
  );

  useEffect(() => {
    void requestPersistentStorage();
    return onNavigate(() => setRoute(parsePath(window.location.pathname)));
  }, []);

  // Device GPS only while the report shell is open. clearWatch on leave.
  // A missing fix must not block the form (the hook never throws).
  useEffect(() => {
    if (route.name !== "report") {
      stopWatch();
      return;
    }
    startWatch();
    return () => stopWatch();
  }, [route.name]);

  const demoOn =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("demo") === "1";

  if (route.name === "officer") {
    return (
      <>
        <TopNav showLanguage={false} />
        <DemoBanner />
        <Suspense
          fallback={
            <p className="p-6 text-sm text-gray-600" data-testid="officer-loading">
              Loading…
            </p>
          }
        >
          <OfficerShell />
        </Suspense>
        <ToastHost />
      </>
    );
  }

  if (route.name === "packet") {
    return (
      <div className="app-frame mx-auto flex min-h-dvh max-w-md flex-col bg-white">
        <header className="flex items-center justify-between gap-2 border-b border-gray-200 px-4 py-3">
          <h1 className="text-lg font-bold leading-tight text-teal-900">{t("app.title")}</h1>
        </header>
        <main className="flex-1">
          <EvidencePacket reportId={route.id} />
        </main>
      </div>
    );
  }

  return (
    <div className="app-frame mx-auto flex min-h-dvh max-w-md flex-col bg-white">
      <TopNav />
      <DemoBanner />
      {route.name === "home" ? (
        <Suspense
          fallback={
            <p className="p-6 text-sm text-gray-600" data-testid="landing-loading">
              Loading…
            </p>
          }
        >
          <LandingPage />
        </Suspense>
      ) : (
        <>
          <UnsentBanner />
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
                {tabId === "form" ? t("nav.form") : tabId === "list" ? t("nav.list") : t("nav.data")}
              </button>
            ))}
          </div>
          <main className="flex-1 space-y-6 px-4 py-4">
            {tab === "form" && <Disclaimer />}
            {tab === "form" ? (
              <ReportForm />
            ) : tab === "list" ? (
              <ReportList onCreate={() => setTab("form")} />
            ) : (
              <WipePanel />
            )}
          </main>
          <SiteFooter />
          <footer className="sticky bottom-0 border-t border-gray-200 bg-white px-4 py-2">
            <StatusPill />
          </footer>
        </>
      )}
      {demoOn && (
        <Suspense fallback={null}>
          <DemoToolbar />
        </Suspense>
      )}
      <ToastHost />
    </div>
  );
}
