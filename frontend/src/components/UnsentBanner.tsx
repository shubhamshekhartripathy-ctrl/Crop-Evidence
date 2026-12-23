import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import { watchUnsent } from "../lib/unsent";

/** Top-of-/report cue. Hidden when every draft on this phone has a receipt. */
export default function UnsentBanner() {
  const { t } = useI18n();
  const [count, setCount] = useState(0);

  useEffect(() => watchUnsent(setCount), []);

  if (count <= 0) return null;
  return (
    <p
      role="status"
      data-testid="unsent-banner"
      className="mx-4 mt-3 rounded-md border-2 border-amber-500 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-950"
    >
      {t("list.unsent").replace("{n}", String(count))}
    </p>
  );
}
