import { LOCALE_LABELS, useI18n, type Locale } from "../../lib/i18n";
import { navigate } from "../../lib/router";

function demoOn(): boolean {
  const flagged = import.meta.env.VITE_DEMO_MODE === "true";
  const query =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("demo") === "1";
  return flagged || query;
}

/**
 * Persistent product nav. Lives in the precached shell because /report is
 * the installed app. Demo Simulator is hidden unless the build flag or
 * ?demo=1 is set — same gate as the landing CTA.
 */
export default function TopNav({ showLanguage = true }: { showLanguage?: boolean }) {
  const { t, locale, setLocale } = useI18n();
  const demo = demoOn();

  const item =
    "min-h-11 rounded-md px-2 py-1 text-sm font-semibold text-teal-800";

  return (
    <header className="sticky top-0 z-40 border-b border-gray-200 bg-white" data-testid="top-nav">
      <div className="flex flex-wrap items-center gap-1 px-3 py-2">
        <h1 className="mr-auto text-base font-bold leading-tight text-teal-900">
          <button type="button" onClick={() => navigate("/")} className="text-left">
            {t("app.title")}
          </button>
        </h1>
        <nav className="flex flex-wrap items-center gap-1" aria-label={t("app.title")}>
          <button type="button" className={item} data-testid="nav-home" onClick={() => navigate("/")}>
            {t("nav.home")}
          </button>
          <button type="button" className={item} data-testid="nav-report" onClick={() => navigate("/report")}>
            {t("nav.report")}
          </button>
          <button type="button" className={item} data-testid="nav-officer" onClick={() => navigate("/officer")}>
            {t("nav.officer")}
          </button>
          {demo && (
            <button
              type="button"
              className={item}
              data-testid="nav-demo"
              onClick={() => navigate("/report?demo=1")}
            >
              {t("nav.demo")}
            </button>
          )}
        </nav>
        {showLanguage && (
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
        )}
      </div>
    </header>
  );
}
