import { useI18n } from "../lib/i18n";

const demoMode =
  import.meta.env.VITE_DEMO_MODE === "true" ||
  new URLSearchParams(window.location.search).get("demo") === "1";

export default function DemoBanner() {
  const { t } = useI18n();
  if (!demoMode) return null;
  return (
    <div
      role="alert"
      className="bg-amber-300 px-4 py-2 text-center text-sm font-semibold text-amber-950"
    >
      {t("banner.demo")}
    </div>
  );
}
