import { useI18n } from "../../lib/i18n";
import { navigate } from "../../lib/router";
import { landingCopy } from "./landingStrings";

function demoAvailable(): boolean {
  const flagged = import.meta.env.VITE_DEMO_MODE === "true";
  const query =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("demo") === "1";
  return flagged || query;
}

/**
 * Public landing page. Lazy-loaded and excluded from the precache
 * (globIgnores: Landing*). Short CTA labels come from the catalogs; the
 * paragraphs below come from landingStrings.ts.
 */
export default function LandingPage() {
  const { t, locale } = useI18n();
  const copy = landingCopy(locale);
  const showDemo = demoAvailable();

  return (
    <div className="flex-1">
      <section className="px-4 pb-4 pt-6">
        <h2 className="text-2xl font-bold leading-tight text-teal-950">{copy.problem}</h2>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="landing-start"
            onClick={() => navigate("/report")}
            className="min-h-11 rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white"
          >
            {t("nav.report")}
          </button>
          <button
            type="button"
            data-testid="landing-officer"
            onClick={() => navigate("/officer")}
            className="min-h-11 rounded-md border border-teal-700 px-4 py-2 text-sm font-semibold text-teal-800"
          >
            {t("nav.officer")}
          </button>
          {showDemo && (
            <button
              type="button"
              data-testid="landing-demo"
              onClick={() => navigate("/report?demo=1")}
              className="min-h-11 rounded-md border border-gray-400 px-4 py-2 text-sm font-semibold text-gray-800"
            >
              {t("nav.demo")}
            </button>
          )}
        </div>
      </section>

      <section className="mx-4 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2" aria-label={copy.stepsTitle}>
        <h2 className="text-xs font-bold uppercase tracking-wide text-teal-800">{copy.stepsTitle}</h2>
        <ol className="mt-1 space-y-1 text-sm leading-snug text-teal-950">
          {copy.steps.map((step, i) => (
            <li key={step} className="flex gap-2">
              <span className="font-bold text-teal-800" aria-hidden>
                {i + 1}.
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-4 px-4">
        <h2 className="text-sm font-semibold text-gray-900">{copy.guaranteesTitle}</h2>
        <ul className="mt-2 space-y-2 text-sm text-gray-700">
          {copy.guarantees.map((g) => (
            <li key={g} className="rounded-lg border border-gray-200 p-3">
              {g}
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-4 px-4 pb-6">
        <h2 className="text-sm font-semibold text-gray-900">{copy.privacyTitle}</h2>
        <p className="mt-1 text-sm text-gray-600">{copy.privacyBody}</p>
        <p className="mt-3 text-xs text-gray-500">
          {t("disclaimer.title")} — {t("disclaimer.helpline")}
        </p>
      </section>
    </div>
  );
}
