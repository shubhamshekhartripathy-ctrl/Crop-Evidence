import { useCallback, useEffect, useState } from "react";
import { fetchSummary } from "../lib/api";
import { onSyncState } from "../lib/sync";
import { db, type DraftRow } from "../db";
import { useI18n } from "../lib/i18n";
import { claimLabel, cropLabel, districtLabel, windowLabel } from "../lib/labels";
import { formatDeviceTime, formatServerUtc } from "../lib/format";
import { compute72hStatus } from "../lib/window72h";
import { navigate } from "../lib/router";

interface Row {
  id: string;
  district: string;
  crop_type: string;
  claim_type: string;
  received_at: string;
  has_photo: boolean;
}

/**
 * Two sections:
 *  1. "My reports" — local db.drafts (offline-truthful): per-card 72h state,
 *     device-clock labelled until a server receipt exists, tap -> packet.
 *  2. The zero-PII server /summary demo list (Phase 1 privacy rule intact).
 */
export default function ReportList({ onCreate }: { onCreate?: () => void }) {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [mine, setMine] = useState<DraftRow[]>([]);

  const load = useCallback(async () => {
    const res = await fetchSummary();
    if (res.status === 200 && Array.isArray(res.body)) {
      setRows(res.body as unknown as Row[]);
      setFailed(false);
    } else {
      setRows(null);
      setFailed(true);
    }
    const drafts = await db.drafts.orderBy("updatedAt").reverse().toArray();
    setMine(drafts);
  }, []);

  useEffect(() => {
    void load();
    return onSyncState(({ phase }) => {
      if (phase === "idle") void load();
    });
  }, [load]);

  return (
    <section className="space-y-6">
      {/* 1. My reports — this device's drafts, with computed 72h state. */}
      <div className="space-y-3">
        <h2 className="text-xl font-bold">{t("list.my_reports")}</h2>
        {mine.length === 0 && (
          <div className="rounded-lg border border-gray-200 p-4" data-testid="list-empty-card">
            <p className="text-sm text-gray-700" data-testid="list-empty">
              {typeof navigator !== "undefined" && navigator.onLine
                ? t("list.mine_empty")
                : t("list.offline_empty")}
            </p>
            {onCreate && (
              <button
                type="button"
                onClick={onCreate}
                data-testid="list-create"
                className="mt-3 min-h-11 rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white"
              >
                {t("nav.form")}
              </button>
            )}
          </div>
        )}
        {mine.map((d) => {
          const payload = d.payload as Record<string, unknown>;
          const claimType = String(payload.claim_type ?? "UNINSURED_RELIEF");
          const damageAt = String(payload.damage_observed_at ?? "");
          const hasReceipt = Boolean(d.receipt);
          const status = hasReceipt
            ? d.receipt!.window_72h_status
            : compute72hStatus(
                claimType,
                damageAt,
                d.intimation?.intimatedAt ?? null,
                new Date(),
              );
          return (
            <button
              key={d.id}
              type="button"
              onClick={() => navigate(`/packet/${d.id}`)}
              aria-label={t("list.open")}
              className="block w-full rounded-md border border-gray-200 p-3 text-left text-sm hover:bg-gray-50"
              data-testid="my-report-card"
            >
              <div className="flex justify-between gap-2">
                <span className="font-semibold">
                  {districtLabel(t, String(payload.district ?? ""))} ·{" "}
                  {cropLabel(t, String(payload.crop_type ?? ""))}
                </span>
                <span className="text-gray-500">{claimLabel(t, claimType)}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                {!d.frozen ? (
                  <span className="rounded-full bg-gray-200 px-2 py-0.5 text-xs font-semibold text-gray-700">
                    {t("list.draft")}
                  </span>
                ) : (
                  <>
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                        status === "REPORTED_IN_TIME" || status === "NOT_APPLICABLE"
                          ? "bg-green-100 text-green-800"
                          : status === "STILL_OPEN"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-rose-100 text-rose-800"
                      }`}
                      data-testid="card-window-status"
                    >
                      {windowLabel(t, status)}
                    </span>
                    {!hasReceipt && (
                      <span className="text-xs text-gray-500">{t("clock.device")}</span>
                    )}
                  </>
                )}
              </div>
              <div className="mt-1 text-xs text-gray-500">
                {t("form.damage_observed_at")}: {formatDeviceTime(damageAt, locale)}
              </div>
            </button>
          );
        })}
      </div>

      {/* 2. Server demo list — non-personal fields only (phase-1 rule). */}
      <div className="space-y-3">
        <h2 className="text-xl font-bold">{t("list.title")}</h2>
        {failed && (
          <p className="rounded-md bg-amber-100 px-3 py-2 text-sm">{t("list.unavailable")}</p>
        )}
        {rows && rows.length === 0 && (
          <div className="rounded-lg border border-gray-200 p-4" data-testid="server-empty-card">
            <p className="text-sm text-gray-700">{t("list.empty")}</p>
          </div>
        )}
        {rows?.map((r) => (
          <div key={r.id} className="rounded-md border border-gray-200 p-3 text-sm">
            <div className="flex justify-between">
              <span className="font-semibold">{districtLabel(t, r.district)}</span>
              <span className="text-gray-500">{cropLabel(t, r.crop_type)}</span>
            </div>
            <div className="mt-1 flex justify-between text-gray-600">
              <span>{claimLabel(t, r.claim_type)}</span>
              <span>
                {t("list.photo")}: {r.has_photo ? t("list.yes") : t("list.no")}
              </span>
            </div>
            <div className="mt-1 text-xs text-gray-500">
              {t("list.received")}: {formatServerUtc(r.received_at, locale)}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
