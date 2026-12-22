import { useI18n } from "../../lib/i18n";

/**
 * One compact line on the precached report shell. Reuses existing catalog
 * keys — no new paragraph. The longer landing footer lives in the lazy chunk.
 */
export default function SiteFooter() {
  const { t } = useI18n();
  return (
    <footer className="border-t border-gray-200 px-4 py-3 text-center text-xs text-gray-600">
      <p>
        <a href="tel:14447" className="font-semibold text-teal-800">
          {t("disclaimer.helpline")}
        </a>
        {" · "}
        {t("disclaimer.title")}
      </p>
    </footer>
  );
}
