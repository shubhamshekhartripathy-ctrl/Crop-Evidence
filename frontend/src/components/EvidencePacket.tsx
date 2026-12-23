import { useEffect, useRef, useState } from "react";
import { db, type DraftRow, type PhotoRow } from "../db";
import { onSyncState } from "../lib/sync";
import { useI18n } from "../lib/i18n";
import en from "../i18n/en.json";
import {
  captureSourceLabel,
  claimLabel,
  cropLabel,
  districtLabel,
  photoKindLabel,
  tenureLabel,
  windowLabel,
} from "../lib/labels";
import { formatArea, formatDeviceTime, formatPct, formatServerUtc } from "../lib/format";
import { compute72hStatus } from "../lib/window72h";
import { navigate } from "../lib/router";
import { shareText, shareViaWhatsApp } from "../lib/shareText";
import { emitToast } from "../lib/toast";
import GuidancePanel from "./GuidancePanel";
import IntimationForm from "./IntimationForm";

/** Bilingual label: active locale + English gloss in parentheses (packet rule). */
function Bi({ k }: { k: string }) {
  const { t, locale } = useI18n();
  const enText = (en as unknown as Record<string, string>)[k] ?? k;
  return (
    <>
      {t(k)}
      {locale !== "en" && (
        <span className="bi-en text-gray-500"> ({enText})</span>
      )}
    </>
  );
}

/**
 * Evidence Packet = read-only detail view + native print target
 * (window.print() -> Save as PDF; no jsPDF, so Indic ligatures stay intact).
 *
 * Honesty rule: no server receipt => prominent "Not yet received by server"
 * banner with the local capture summary and photo SHA-256 hashes; with a
 * receipt => server fields (UTC-labelled), intimation docket, per-photo
 * kind / capture source / SHA-256 / thumbnail.
 */
export default function EvidencePacket({ reportId }: { reportId: string }) {
  const { t, locale } = useI18n();
  const [draft, setDraft] = useState<DraftRow | null>(null);
  const [photos, setPhotos] = useState<PhotoRow[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [missing, setMissing] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let alive = true;
    const reload = () => {
      void db.drafts.get(reportId).then((d) => {
        if (!alive) return;
        if (!d) setMissing(true);
        else setDraft(d);
      });
      void db.photos
        .where("reportId")
        .equals(reportId)
        .toArray()
        .then((p) => alive && setPhotos(p));
    };
    reload();
    // Phase 6: when an outbox flush finishes (e.g. reconnect delivered the
    // receipt), re-read the draft so the packet flips from "Not yet
    // received" to the server receipt without a manual reload.
    const off = onSyncState((st) => {
      if (st.phase === "idle") reload();
    });
    return () => {
      alive = false;
      off();
    };
  }, [reportId]);

  // Thumbnail object URLs: created per photo set, revoked ONLY on unmount or
  // blob-set change so images never vanish during the print preview dialog.
  useEffect(() => {
    const map: Record<string, string> = {};
    for (const p of photos) {
      map[p.id] = URL.createObjectURL(p.blob);
    }
    setUrls(map);
    return () => {
      for (const u of Object.values(map)) URL.revokeObjectURL(u);
    };
  }, [photos]);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  if (missing) {
    return (
      <section className="p-4">
        <h1 className="text-xl font-bold">{t("packet.title")}</h1>
        <p className="mt-2 text-sm text-gray-600">{t("list.unavailable")}</p>
        <button
          type="button"
          onClick={() => navigate("/report")}
          className="mt-4 min-h-11 rounded-md border border-gray-400 px-4 py-2 font-semibold"
        >
          {t("common.back")}
        </button>
      </section>
    );
  }

  if (!draft) return <p className="p-4 text-sm text-gray-500">…</p>;

  const payload = draft.payload as Record<string, unknown>;
  const claimType = String(payload.claim_type ?? "UNINSURED_RELIEF");
  const damageAt = String(payload.damage_observed_at ?? "");
  const receipt = draft.receipt ?? null;
  const hasReceipt = receipt !== null;

  const status = hasReceipt
    ? (receipt!.window_72h_status as ReturnType<typeof compute72hStatus>)
    : compute72hStatus(claimType, damageAt, draft.intimation?.intimatedAt ?? null, new Date());

  const summary = shareText({
    id: draft.id,
    district: districtLabel(t, String(payload.district ?? "")),
    crop: cropLabel(t, String(payload.crop_type ?? "")),
    damageObservedAt: damageAt,
    hasReceipt,
    photoShas: photos.map((p) => p.clientSha256),
  });

  const copySummary = async () => {
    try {
      await navigator.clipboard.writeText(summary);
      emitToast(t("toast.copied"));
    } catch {
      emitToast(t("toast.copy_failed"), "err");
    }
  };

  return (
    <section className="space-y-4 p-4" data-testid="evidence-packet">
      <div className="flex items-center justify-between gap-2 print:block">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="text-xl font-bold outline-none"
        >
          <Bi k="packet.title" />
        </h1>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => navigate("/report")}
            className="min-h-11 rounded-md border border-gray-400 px-3 py-2 text-sm font-semibold"
          >
            {t("packet.back")}
          </button>
          <button
            type="button"
            onClick={() => void shareViaWhatsApp(summary)}
            data-testid="packet-whatsapp"
            className="min-h-11 rounded-md border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-800"
          >
            {t("packet.whatsapp")}
          </button>
          <button
            type="button"
            onClick={() => void copySummary()}
            data-testid="packet-copy"
            className="min-h-11 rounded-md border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-800"
          >
            {t("packet.copy")}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="min-h-11 rounded-md bg-teal-700 px-3 py-2 text-sm font-semibold text-white"
          >
            {t("packet.print")}
          </button>
        </div>
      </div>

      <GuidancePanel
        status={status}
        source={hasReceipt ? "server" : "device"}
        damageObservedAt={damageAt}
      />
      {claimType === "INSURED_PMFBY" && (
        <IntimationForm
          reportId={draft.id}
          claimType={claimType}
          damageObservedAt={damageAt}
        />
      )}

      {/* Honesty banner — before a server receipt exists. */}
      {!hasReceipt && (
        <div
          role="alert"
          className="rounded-md border-2 border-amber-500 bg-amber-50 p-3"
          data-testid="packet-not-received"
        >
          <p className="font-bold text-amber-900">
            <Bi k="review.not_sent" />
          </p>
          <p className="mt-1 text-sm text-amber-900">
            {t("packet.local_summary")}: {t("clock.device")}
          </p>
          <p className="text-sm text-amber-900">
            {t("form.damage_observed_at")}: {formatDeviceTime(damageAt, locale)}
            {draft.intimation && (
              <>
                {" · "}
                {t("intimation.at")}: {formatDeviceTime(draft.intimation.intimatedAt, locale)}
              </>
            )}
          </p>
        </div>
      )}

      <dl className="divide-y divide-gray-200 rounded-md border border-gray-200 text-sm">
        <div className="flex justify-between gap-2 px-3 py-2">
          <dt className="text-gray-600"><Bi k="packet.report_id" /></dt>
          <dd className="break-all font-medium" data-testid="packet-report-id">
            {draft.id}
          </dd>
        </div>
        <Row k="form.farmer_name" v={String(payload.farmer_name ?? "—")} />
        <Row k="form.phone" v={String(payload.phone ?? "—")} />
        <Row k="form.district" v={districtLabel(t, String(payload.district ?? ""))} />
        <Row k="form.village" v={String(payload.village ?? "—")} />
        <Row k="form.tenure" v={tenureLabel(t, String(payload.tenure ?? ""))} />
        <Row k="form.crop_type" v={cropLabel(t, String(payload.crop_type ?? ""))} />
        <Row k="form.claim_type" v={claimLabel(t, claimType)} />
        <Row k="form.damage_observed_at" v={formatDeviceTime(damageAt, locale)} />
        <Row
          k="form.damaged_area_acres"
          v={formatArea(Number(payload.damaged_area_acres ?? 0), locale)}
        />
        <Row
          k="form.estimated_loss_pct"
          v={formatPct(Number(payload.estimated_loss_pct ?? 0), locale)}
        />

        {hasReceipt && (
          <>
            <div className="flex justify-between gap-2 px-3 py-2">
              <dt className="text-gray-600"><Bi k="receipt.title" /></dt>
              <dd className="text-right font-medium" data-testid="packet-receipt">
                <span className="block">
                  <Bi k="receipt.submitted" />: {formatServerUtc(receipt!.submitted_at ?? receipt!.received_at, locale)}
                </span>
                <span className="block">
                  <Bi k="packet.received" />: {formatServerUtc(receipt!.received_at, locale)}
                </span>
                <span className="block">
                  <Bi k="receipt.photos" />: {receipt!.photo_count}
                </span>
                <span className="block">
                  <Bi k="receipt.window" />: {windowLabel(t, receipt!.window_72h_status)}
                </span>
              </dd>
            </div>
            <div className="flex justify-between gap-2 px-3 py-2">
              <dt className="text-gray-600"><Bi k="packet.intimation" /></dt>
              <dd className="text-right font-medium" data-testid="packet-intimation">
                {draft.intimation ? (
                  <>
                    {draft.intimation.docketNumber} ·{" "}
                    {formatServerUtc(draft.intimation.intimatedAt, locale)}
                  </>
                ) : (
                  t("packet.no_intimation")
                )}
              </dd>
            </div>
          </>
        )}
      </dl>

      <div className="space-y-3">
        <h2 className="font-bold">
          <Bi k="packet.photos_heading" />
        </h2>
        {photos.length === 0 && <p className="text-sm text-gray-600">{t("photo.none")}</p>}
        {photos.map((p) => (
          <figure
            key={p.id}
            className="photo-row break-inside-avoid rounded-md border border-gray-200 p-2"
          >
            {urls[p.id] && (
              <img
                src={urls[p.id]}
                alt={photoKindLabel(t, p.kind)}
                className="h-40 w-full rounded object-cover"
              />
            )}
            <figcaption className="mt-1 space-y-0.5 text-xs text-gray-700">
              <p className="font-semibold">{photoKindLabel(t, p.kind)}</p>
              <p>
                <Bi k="packet.capture_source" />: {captureSourceLabel(t, p.captureSource)}
              </p>
              {p.capturedAt && (
                <p>
                  <Bi k="packet.captured_at" />: {formatDeviceTime(p.capturedAt, locale)}
                </p>
              )}
              <p className="break-all font-mono" data-testid={`packet-sha-${p.kind}`}>
                <Bi k="packet.sha" />: {p.clientSha256}
              </p>
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-2 px-3 py-2">
      <dt className="text-gray-600">
        <Bi k={k} />
      </dt>
      <dd className="text-right font-medium">{v}</dd>
    </div>
  );
}
