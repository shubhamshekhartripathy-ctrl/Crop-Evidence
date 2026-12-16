import { useEffect, useRef, useState } from "react";
import { db, type PhotoKind, type Receipt } from "../db";
import { runSync } from "../lib/sync";
import { compute72hStatus } from "../lib/window72h";
import { useI18n } from "../lib/i18n";
import {
  claimLabel,
  cropLabel,
  districtLabel,
  tenureLabel,
  windowLabel,
} from "../lib/labels";
import { formatArea, formatDeviceTime, formatPct } from "../lib/format";
import { navigate } from "../lib/router";
import PhotoSlot, { type SlotPhoto } from "./PhotoSlot";
import IntimationForm from "./IntimationForm";

type Photos = Partial<Record<PhotoKind, SlotPhoto>>;

interface Props {
  payload: Record<string, unknown>;
  photos: Photos;
  reportId: string;
  onBack: () => void;
  onReset: () => void;
  onPick: (file: File, source: "CAMERA_BUTTON" | "FILE_BUTTON", kind: PhotoKind) => void;
  onRemove: (kind: PhotoKind) => void;
}

/**
 * Freeze gate (D1): photos AND payload stay editable until "Confirm & Send".
 * Confirming freezes both and enqueues create -> photos -> submit. After that
 * queued ops only retry the fixed photo_ids - no DELETE endpoint (D1).
 */
export default function ReviewScreen({ payload, photos, reportId, onBack, onReset, onPick, onRemove }: Props) {
  const { t, locale } = useI18n();
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // A11y: move focus to the heading when entering the Review Screen.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  async function sendNow() {
    setSending(true);
    await db.drafts.update(reportId, { frozen: true, state: "queued" });

    // Outbox order per report: create -> photos -> submit (spec section 8).
    await db.outbox.add({ reportId, type: "create", attempts: 0, nextAttemptAt: Date.now(), done: 0 });
    const photoIds: string[] = [];
    for (const kind of ["WIDE", "CLOSEUP", "LANDMARK"] as PhotoKind[]) {
      const row = await db.photos.where("reportId").equals(reportId).and((p) => p.kind === kind).first();
      if (row) {
        photoIds.push(row.id);
        await db.outbox.add({
          reportId, type: "photo", photoId: row.id,
          attempts: 0, nextAttemptAt: Date.now(), done: 0,
        });
      }
    }
    await db.outbox.add({
      reportId, type: "submit", photoIds,
      attempts: 0, nextAttemptAt: Date.now(), done: 0,
    });
    await runSync();

    const draft = await db.drafts.get(reportId);
    setReceipt(draft?.receipt ?? null); // null == not received yet (honest state)
    setDone(true);
    setSending(false);
  }

  const claimType = String(payload.claim_type ?? "UNINSURED_RELIEF");
  const damageAt = String(payload.damage_observed_at ?? "");
  const rows: Array<[string, string]> = [
    [t("form.farmer_name"), String(payload.farmer_name ?? "")],
    [t("form.phone"), String(payload.phone ?? "")],
    [t("form.district"), districtLabel(t, String(payload.district ?? ""))],
    [t("form.village"), String(payload.village ?? "")],
    [t("form.survey_number"), String(payload.survey_number ?? "—")],
    [t("form.tenure"), tenureLabel(t, String(payload.tenure ?? ""))],
    [t("form.crop_type"), cropLabel(t, String(payload.crop_type ?? ""))],
    [t("form.claim_type"), claimLabel(t, claimType)],
    [t("form.insurance_application_no"), String(payload.insurance_application_no ?? "—")],
    [t("form.damage_observed_at"), formatDeviceTime(damageAt, locale)],
    [t("form.damaged_area_acres"), formatArea(Number(payload.damaged_area_acres ?? 0), locale)],
    [t("form.estimated_loss_pct"), formatPct(Number(payload.estimated_loss_pct ?? 0), locale)],
  ];

  const previewStatus = compute72hStatus(
    claimType,
    damageAt,
    null,
    new Date(),
  );

  return (
    <section className="space-y-4">
      <h2 ref={headingRef} tabIndex={-1} className="text-xl font-bold outline-none">
        {t("review.title")}
      </h2>
      <p className="rounded-md border-2 border-rose-600 bg-rose-50 p-3 text-sm font-semibold text-rose-900">
        {t("review.changeable")}
      </p>

      {!done && (
        <p className="rounded-md bg-amber-50 p-2 text-sm text-amber-900">
          {t("receipt.window")}: {windowLabel(t, previewStatus)} · {t("clock.device")}
        </p>
      )}

      {/* Photos remain replaceable/removable UNTIL Confirm & Send (D1). */}
      {!done && (
        <div className="space-y-3">
          {(["WIDE", "CLOSEUP", "LANDMARK"] as PhotoKind[]).map((kind) => (
            <PhotoSlot
              key={kind}
              kind={kind}
              photo={photos[kind] ?? null}
              required={kind === "WIDE"}
              compact
              onPick={onPick}
              onRemove={onRemove}
            />
          ))}
        </div>
      )}

      <dl className="divide-y divide-gray-200 rounded-md border border-gray-200">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between px-3 py-2 text-sm">
            <dt className="text-gray-600">{k}</dt>
            <dd className="text-right font-medium text-gray-900">{v}</dd>
          </div>
        ))}
      </dl>

      {done ? (
        <div className="space-y-4">
          {receipt ? (
            <div className="rounded-md bg-green-50 p-3 text-sm">
              <p className="font-semibold text-green-900">{t("receipt.title")}</p>
              <p>{t("receipt.submitted")}: {String(receipt.submitted_at)}</p>
              <p>{t("receipt.photos")}: {receipt.photo_count}</p>
              <p>{t("receipt.window")}: {windowLabel(t, receipt.window_72h_status)}</p>
            </div>
          ) : (
            <p className="rounded-md bg-amber-100 px-3 py-2 font-semibold text-amber-900">
              {t("sync.pending")} — {t("review.not_sent")}
            </p>
          )}
          <IntimationForm
            reportId={reportId}
            claimType={claimType}
            damageObservedAt={damageAt}
          />
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => navigate(`/packet/${reportId}`)}
              className="min-h-11 flex-1 rounded-md bg-teal-700 px-4 py-2 font-semibold text-white"
            >
              {t("review.packet")}
            </button>
            <button
              type="button"
              onClick={onReset}
              className="min-h-11 rounded-md border border-teal-700 px-4 py-2 font-semibold text-teal-800"
            >
              {t("nav.form")}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex gap-3">
          <button
            type="button"
            onClick={onBack}
            disabled={sending}
            className="min-h-11 rounded-md border border-gray-400 px-4 py-2 font-semibold disabled:opacity-50"
          >
            {t("review.back")}
          </button>
          <button
            type="button"
            onClick={() => void sendNow()}
            disabled={sending}
            className="min-h-11 flex-1 rounded-md bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-50"
          >
            {t("review.send")}
          </button>
        </div>
      )}
    </section>
  );
}
