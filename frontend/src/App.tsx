import { useEffect, useState } from "react";
import DemoBanner from "./components/DemoBanner";
import Disclaimer from "./components/Disclaimer";
import ReportForm from "./components/ReportForm";
import ReportList from "./components/ReportList";
import StatusPill from "./components/StatusPill";
import { requestPersistentStorage } from "./db";
import { LOCALE_LABELS, useI18n, type Locale } from "./lib/i18n";

export default function App() {
  const { t, locale, setLocale } = useI18n();
  const [tab, setTab] = useState<"form" | "list">("form");

  useEffect(() => {
    void requestPersistentStorage();
  }, []);

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col bg-white">
      <DemoBanner />
      <header className="flex items-center justify-between gap-2 border-b border-gray-200 px-4 py-3">
        <h1 className="text-lg font-bold leading-tight text-teal-900">{t("app.title")}</h1>
        <select
          aria-label="Language"
          className="rounded-md border border-gray-300 px-2 py-1 text-sm"
          value={locale}
          onChange={(e) => setLocale(e.target.value as Locale)}
        >
          {(Object.keys(LOCALE_LABELS) as Locale[]).map((l) => (
            <option key={l} value={l}>
              {LOCALE_LABELS[l]}
            </option>
          ))}
        </select>
      </header>

      <div className="flex gap-2 px-4 pt-3">
        {(["form", "list"] as const).map((tabId) => (
          <button
            key={tabId}
            type="button"
            onClick={() => setTab(tabId)}
            className={`rounded-full px-4 py-1.5 text-sm font-semibold ${
              tab === tabId ? "bg-teal-700 text-white" : "bg-gray-100 text-gray-700"
            }`}
          >
            {tabId === "form" ? t("nav.form") : t("nav.list")}
          </button>
        ))}
      </div>

      <main className="flex-1 space-y-6 px-4 py-4">
        <Disclaimer />
        {tab === "form" ? <ReportForm /> : <ReportList />}
      </main>

      <footer className="sticky bottom-0 border-t border-gray-200 bg-white px-4 py-2">
        <StatusPill />
      </footer>
    </div>
  );
}
