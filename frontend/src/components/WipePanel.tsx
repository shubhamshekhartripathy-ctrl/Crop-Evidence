import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import { detectUnsynced, wipeLocalData, type UnsyncedSummary } from "../lib/wipe";

/**
 * "Clear local copy from this phone" (D1-aligned, local-only).
 * Three honest layers: what is on this phone, a prominent warning when
 * anything has NOT reached the server, and an explicit statement that
 * server-held reports are NOT deleted by this action.
 */
export default function WipePanel() {
  const { t } = useI18n();
  const [unsynced, setUnsynced] = useState<UnsyncedSummary | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    void detectUnsynced().then(setUnsynced);
  }, []);

  async function confirmWipe() {
    await wipeLocalData();
    setConfirming(false);
    setDone(true);
  }

  if (done) {
    return (
      <section className="rounded-lg border border-teal-700 bg-teal-50 p-4 text-sm text-teal-950">
        <h2 className="text-lg font-bold">{t("wipe.title")}</h2>
        <p className="mt-2 font-semibold">{t("wipe.done")}</p>
        <p className="mt-1">{t("wipe.keep_note")}</p>
        <p className="mt-2">{t("wipe.server_note")}</p>
      </section>
    );
  }

  const hasUnsynced = (unsynced?.total ?? 0) > 0;

  return (
    <section className="space-y-3 rounded-lg border border-rose-300 bg-rose-50 p-4">
      <h2 className="text-lg font-bold text-rose-950">{t("wipe.title")}</h2>
      <p className="text-sm text-rose-950">{t("wipe.desc")}</p>

      {hasUnsynced && (
        <p
          role="alert"
          className="rounded-md border-2 border-rose-600 bg-white p-3 text-sm font-semibold text-rose-900"
          data-testid="wipe-warning"
        >
          {t("wipe.warning")
            .replace("{n}", String(unsynced?.unsyncedDrafts ?? 0))
            .replace("{m}", String(unsynced?.pendingOps ?? 0))}
        </p>
      )}

      <p className="text-xs font-medium text-rose-950">{t("wipe.server_note")}</p>

      {confirming ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("wipe.confirm_title")}
          className="space-y-3 rounded-md border-2 border-rose-600 bg-white p-3"
          data-testid="wipe-confirm"
        >
          <p className="text-sm font-semibold">{t("wipe.confirm_title")}</p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setConfirming(false)}
              className="min-h-11 rounded-md border border-gray-400 px-4 py-2 font-semibold"
            >
              {t("wipe.cancel")}
            </button>
            <button
              type="button"
              onClick={() => void confirmWipe()}
              data-testid="wipe-confirm-yes"
              className="min-h-11 flex-1 rounded-md bg-rose-700 px-4 py-2 font-semibold text-white"
            >
              {t("wipe.confirm")}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          data-testid="wipe-open"
          className="min-h-11 w-full rounded-md bg-rose-700 px-4 py-2 font-semibold text-white"
        >
          {t("wipe.title")}
        </button>
      )}
    </section>
  );
}
