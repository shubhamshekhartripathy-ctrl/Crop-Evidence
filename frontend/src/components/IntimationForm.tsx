import { useState } from "react";
import { queueIntimation } from "../lib/sync";
import { compute72hStatus } from "../lib/window72h";
import { useI18n } from "../lib/i18n";
import { windowLabel } from "../lib/labels";

interface Props {
  reportId: string;
  claimType: string;
  damageObservedAt: string;
}

/**
 * Post-freeze "Record official intimation" (docket + time). Queues a PATCH
 * op offline via the IndexedDB outbox; full trilingual guidance lives in
 * GuidancePanel. The 72h preview uses the DEVICE clock and says so.
 */
export default function IntimationForm({ reportId, claimType, damageObservedAt }: Props) {
  const { t } = useI18n();
  const [docket, setDocket] = useState("");
  const [when, setWhen] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const whenDate = when ? new Date(when) : null;
  const preview = compute72hStatus(
    claimType,
    damageObservedAt,
    whenDate && !Number.isNaN(whenDate.getTime()) ? whenDate.toISOString() : null,
    new Date(),
  );

  function save() {
    const parsed = when ? new Date(when) : null;
    if (!docket.trim() || !parsed || Number.isNaN(parsed.getTime())) {
      setError(t("intimation.error"));
      return;
    }
    if (parsed.getTime() > Date.now() + 5 * 60 * 1000) {
      // Server allows ±15 min clock skew; refuse clearly-future entry here.
      setError(t("intimation.future"));
      return;
    }
    setError(null);
    void queueIntimation(reportId, parsed.toISOString(), docket.trim().slice(0, 64)).then(() =>
      setSaved(true),
    );
  }

  return (
    <div className="rounded-lg border border-gray-300 p-3">
      <p className="text-sm font-semibold">{t("intimation.title")}</p>
      <p className="mt-1 text-xs text-gray-600">{t("intimation.desc")}</p>

      <label className="mt-2 block text-sm" htmlFor="im-when">
        {t("intimation.at")}
      </label>
      <input
        id="im-when"
        type="datetime-local"
        className="mt-1 min-h-11 w-full rounded-md border border-gray-300 px-3 py-2 text-base"
        value={when}
        onChange={(e) => setWhen(e.target.value)}
      />

      <label className="mt-2 block text-sm" htmlFor="im-docket">
        {t("intimation.docket")}
      </label>
      <input
        id="im-docket"
        maxLength={64}
        className="mt-1 min-h-11 w-full rounded-md border border-gray-300 px-3 py-2 text-base"
        value={docket}
        onChange={(e) => setDocket(e.target.value)}
      />

      <p className="mt-2 text-xs text-gray-600">
        {t("receipt.window")}: {windowLabel(t, preview)} · {t("clock.device")}
      </p>

      {error && (
        <p role="alert" className="mt-2 rounded-md bg-rose-100 px-2 py-1 text-xs text-rose-900">
          {error}
        </p>
      )}

      {saved ? (
        <p className="mt-2 rounded-md bg-green-100 px-3 py-2 text-sm text-green-900">
          {t("intimation.saved")}
        </p>
      ) : (
        <button
          type="button"
          onClick={save}
          className="mt-2 min-h-11 rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white"
        >
          {t("intimation.save")}
        </button>
      )}
    </div>
  );
}
