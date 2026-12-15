import { useState } from "react";
import { db, type PhotoKind, type Receipt } from "../db";
import { queueIntimation, runSync } from "../lib/sync";
import { compute72hStatus } from "../lib/window72h";
import { useI18n } from "../lib/i18n";
import PhotoSlot, { type SlotPhoto } from "./PhotoSlot";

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
  const { t } = useI18n();
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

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

  const rows: Array<[string, unknown]> = [
    [t("form.farmer_name"), payload.farmer_name],
    [t("form.phone"), payload.phone],
    [t("form.district"), payload.district],
    [t("form.village"), payload.village],
    [t("form.survey_number"), payload.survey_number ?? "—"],
    [t("form.tenure"), t(`tenure.${String(payload.tenure)}`)],
    [t("form.crop_type"), payload.crop_type],
    [t("form.claim_type"), t(`claim.${String(payload.claim_type)}`)],
    [t("form.insurance_application_no"), payload.insurance_application_no ?? "—"],
    [t("form.damage_observed_at"), String(payload.damage_observed_at)],
    [t("form.damaged_area_acres"), String(payload.damaged_area_acres)],
    [t("form.estimated_loss_pct"), String(payload.estimated_loss_pct)],
  ];

  return (
    <section className="space-y-4">
      <h2 className="text-xl font-bold">{t("review.title")}</h2>
      <p className="rounded-md border-2 border-rose-600 bg-rose-50 p-3 text-sm font-semibold text-rose-900">
        {t("review.changeable")}
      </p>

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
            <dd className="font-medium text-gray-900">{String(v)}</dd>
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
              <p>{t("receipt.window")}: {t(`window.${receipt.window_72h_status}`)}</p>
            </div>
          ) : (
            <p className="rounded-md bg-amber-100 px-3 py-2 font-semibold text-amber-900">
              {t("sync.pending")} — {t("review.not_sent")}
            </p>
          )}
          <IntimationForm
            reportId={reportId}
            claimType={String(payload.claim_type)}
            damageObservedAt={String(payload.damage_observed_at)}
          />
          <button
            type="button"
            onClick={onReset}
            className="rounded-md border border-teal-700 px-4 py-2 font-semibold text-teal-800"
          >
            {t("nav.form")}
          </button>
        </div>
      ) : (
        <div className="flex gap-3">
          <button type="button" onClick={onBack} disabled={sending}
            className="rounded-md border border-gray-400 px-4 py-2 font-semibold">
            {t("review.back")}
          </button>
          <button type="button" onClick={() => void sendNow()} disabled={sending}
            className="flex-1 rounded-md bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-50">
            {t("review.send")}
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * Post-freeze "Record official intimation" (docket + time). Queues a PATCH
 * op offline; full trilingual guidance lands in Phase 3. The 72h preview uses
 * the DEVICE clock and says so.
 */
function IntimationForm({
  reportId,
  claimType,
  damageObservedAt,
}: {
  reportId: string;
  claimType: string;
  damageObservedAt: string;
}) {
  const { t } = useI18n();
  const [docket, setDocket] = useState("");
  const [when, setWhen] = useState("");
  const [saved, setSaved] = useState(false);

  const preview = compute72hStatus(
    claimType,
    damageObservedAt,
    when ? new Date(when).toISOString() : null,
    new Date(),
  );

  async function save() {
    if (!docket.trim() || !when) return;
    await queueIntimation(reportId, new Date(when).toISOString(), docket.trim());
    setSaved(true);
  }

  return (
    <div className="rounded-lg border border-gray-300 p-3">
      <p className="text-sm font-semibold">{t("intimation.title")}</p>
      <p className="mt-1 text-xs text-gray-600">{t("intimation.desc")}</p>
      <label className="mt-2 block text-sm" htmlFor="im-when">{t("intimation.at")}</label>
      <input id="im-when" type="datetime-local" className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-base"
        value={when} onChange={(e) => setWhen(e.target.value)} />
      <label className="mt-2 block text-sm" htmlFor="im-docket">{t("intimation.docket")}</label>
      <input id="im-docket" className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-base"
        value={docket} onChange={(e) => setDocket(e.target.value)} />
      <p className="mt-2 text-xs text-gray-600">
        {t("receipt.window")}: {t(`window.${preview}`)} · {t("clock.device")}
      </p>
      {saved ? (
        <p className="mt-2 rounded-md bg-green-100 px-3 py-2 text-sm text-green-900">{t("intimation.saved")}</p>
      ) : (
        <button type="button" onClick={() => void save()}
          className="mt-2 rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white">
          {t("intimation.save")}
        </button>
      )}
    </div>
  );
}
