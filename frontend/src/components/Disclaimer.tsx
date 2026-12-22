import { useI18n } from "../lib/i18n";

/** The "not an official report" warning - never cut (spec section 11). */
export default function Disclaimer() {
  const { t } = useI18n();
  return (
    <section className="rounded-lg border-2 border-teal-800 bg-white p-3 text-teal-950">
      <p className="inline-block rounded bg-teal-800 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white">
        {t("disclaimer.kicker")}
      </p>
      <h2 className="mt-2 text-base font-bold leading-tight">{t("disclaimer.title")}</h2>
      <p className="mt-2 text-sm leading-snug text-gray-800">{t("disclaimer.body")}</p>
      <p className="mt-2 rounded-md bg-teal-50 px-2 py-1.5 text-sm font-semibold leading-snug text-teal-900">
        {t("disclaimer.window")}
      </p>
      <a
        href="tel:14447"
        className="mt-3 inline-flex min-h-11 items-center rounded-md bg-teal-700 px-4 py-2 font-semibold text-white"
      >
        {t("disclaimer.helpline")}
      </a>
    </section>
  );
}
