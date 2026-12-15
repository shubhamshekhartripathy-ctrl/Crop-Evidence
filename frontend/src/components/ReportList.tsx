import { useCallback, useEffect, useState } from "react";
import { fetchSummary } from "../lib/api";
import { onSyncState } from "../lib/sync";
import { useI18n } from "../lib/i18n";

interface Row {
  id: string;
  district: string;
  crop_type: string;
  claim_type: string;
  received_at: string;
  has_photo: boolean;
}

/** Demo list: non-personal fields only (phase-1 rule; see API summary route). */
export default function ReportList() {
  const { t } = useI18n();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const res = await fetchSummary();
    if (res.status === 200 && Array.isArray(res.body)) {
      setRows(res.body as unknown as Row[]);
      setFailed(false);
    } else {
      setRows(null);
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
    return onSyncState(({ phase }) => {
      if (phase === "idle") void load();
    });
  }, [load]);

  return (
    <section className="space-y-3">
      <h2 className="text-xl font-bold">{t("list.title")}</h2>
      {failed && <p className="rounded-md bg-amber-100 px-3 py-2 text-sm">{t("list.unavailable")}</p>}
      {rows && rows.length === 0 && <p className="text-sm text-gray-600">{t("list.empty")}</p>}
      {rows?.map((r) => (
        <div key={r.id} className="rounded-md border border-gray-200 p-3 text-sm">
          <div className="flex justify-between">
            <span className="font-semibold">{r.district}</span>
            <span className="text-gray-500">{r.crop_type}</span>
          </div>
          <div className="mt-1 flex justify-between text-gray-600">
            <span>{r.claim_type === "INSURED_PMFBY" ? t("claim.INSURED_PMFBY") : t("claim.UNINSURED_RELIEF")}</span>
            <span>
              {t("list.photo")}: {r.has_photo ? t("list.yes") : t("list.no")}
            </span>
          </div>
          <div className="mt-1 text-xs text-gray-500">
            {t("list.received")}: {new Date(r.received_at).toLocaleString()}
          </div>
        </div>
      ))}
    </section>
  );
}
