import { useI18n } from "../lib/i18n";

/** The "not an official report" warning - never cut (spec section 11). */
export default function Disclaimer() {
  const { t } = useI18n();
  return (
    <section className="rounded-lg border-2 border-teal-700 bg-teal-50 p-4 text-teal-950">
      <h2 className="text-lg font-bold">{t("disclaimer.title")}</h2>
      <p className="mt-2 text-sm leading-relaxed">{t("disclaimer.body")}</p>
      <p className="mt-2 text-sm leading-relaxed">{t("disclaimer.window")}</p>
      <a
        href="tel:14447"
        className="mt-3 inline-block rounded-md bg-teal-700 px-4 py-2 font-semibold text-white"
      >
        {t("disclaimer.helpline")}
      </a>
    </section>
  );
}
