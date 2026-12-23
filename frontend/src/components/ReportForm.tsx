import { useEffect, useRef, useState } from "react";
import { CROP_TYPES, ODISHA_DISTRICTS } from "../data/districts";
import { db, type PhotoKind, type PhotoRow } from "../db";
import { compressImage } from "../lib/image";
import { parseExif, type ExifResult } from "../lib/exif";
import { sha256Hex, newClientId, newUploadToken } from "../lib/crypto";
import { CONSENT_VERSION } from "../lib/constants";
import { chooseLocation, getDeviceFix, shouldBackfill } from "../lib/geo";
import { compute72hStatus } from "../lib/window72h";
import GuidancePanel from "./GuidancePanel";
import { getActiveEvent, type ActiveEvent } from "../lib/events";
import { useI18n } from "../lib/i18n";
import PhotoSlot, { type SlotPhoto } from "./PhotoSlot";
import ReviewScreen from "./ReviewScreen";
import { emitToast } from "../lib/toast";

type Photos = Partial<Record<PhotoKind, SlotPhoto>>;

interface FormState {
  name: string;
  phone: string;
  district: string;
  village: string;
  survey: string;
  tenure: "OWNER" | "TENANT" | "SHARECROPPER";
  crop: string;
  claim: "INSURED_PMFBY" | "UNINSURED_RELIEF";
  appNo: string;
  damageAt: string; // <input type="datetime-local"> value
  acres: string;
  pct: string;
  helper: boolean;
  consent: boolean;
}

const EMPTY: FormState = {
  name: "",
  phone: "",
  district: "",
  village: "",
  survey: "",
  tenure: "OWNER",
  crop: "PADDY",
  claim: "INSURED_PMFBY",
  appNo: "",
  damageAt: "",
  acres: "",
  pct: "",
  helper: false,
  consent: false,
};

const SLOT_ORDER: PhotoKind[] = ["WIDE", "CLOSEUP", "LANDMARK"];


function eventLabel(event: { name: string; isSynthetic: boolean }): string {
  // Seed names already start with "SAMPLE DATA". Don't append it again.
  if (event.isSynthetic && !/sample data/i.test(event.name)) {
    return `${event.name} · SAMPLE DATA`;
  }
  return event.name;
}

export default function ReportForm() {
  const { t, locale } = useI18n();
  const [f, setF] = useState<FormState>(EMPTY);
  const [event, setEvent] = useState<ActiveEvent | null>(null);
  const [photos, setPhotos] = useState<Photos>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);

  // Identity of this report is fixed from the first save (client UUID + token).
  const ids = useRef<{ id: string; token: string } | null>(null);
  // Photo ids are stable per slot once assigned (D1: content may change until
  // Confirm & Send; after freeze only the fixed photo_ids are ever retried).
  const photoIds = useRef<Partial<Record<PhotoKind, string>>>({});
  // Phase 5: EXIF captured BEFORE canvas compression strips it; attached
  // to the outbox PhotoRow at persistDraft (sync.ts already uploads it).
  const exifRef = useRef<Partial<Record<PhotoKind, ExifResult | null>>>({});

  useEffect(() => {
    void getActiveEvent().then(setEvent);
  }, []);

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setF((prev) => ({ ...prev, [key]: value }));
  }

  async function onPick(file: File, source: "CAMERA_BUTTON" | "FILE_BUTTON", kind: PhotoKind) {
    setBusy(true);
    setMessage(null);
    try {
      // Phase 5: EXIF first - compressImage re-encodes through a canvas,
      // which strips every APP1 segment. capturedAt/lat/lon come ONLY from
      // EXIF here; when absent they stay undefined (never device clock, D4).
      const exif = await parseExif(file);
      exifRef.current[kind] = exif;
      const blob = await compressImage(file);
      const sha = await sha256Hex(blob);
      setPhotos((prev) => {
        if (prev[kind]) URL.revokeObjectURL(prev[kind]!.url);
        return { ...prev, [kind]: { blob, sha, url: URL.createObjectURL(blob) } };
      });
      if (!photoIds.current[kind]) photoIds.current[kind] = newClientId();
      sessionStorage.setItem("last-capture-source", source);
    } catch {
      setMessage(t("photo.error"));
    } finally {
      setBusy(false);
    }
  }

  function onRemove(kind: PhotoKind) {
    setPhotos((prev) => {
      if (prev[kind]) URL.revokeObjectURL(prev[kind]!.url);
      const next = { ...prev };
      delete next[kind];
      return next;
    });
    delete photoIds.current[kind];
    delete exifRef.current[kind];
  }

  function buildPayload(): Record<string, unknown> {
    return {
      event_id: event!.id,
      farmer_name: f.name.trim(),
      phone: f.phone.trim(),
      district: f.district,
      village: f.village.trim(),
      survey_number: f.survey.trim() || null,
      tenure: f.tenure,
      crop_type: f.crop,
      claim_type: f.claim,
      insurance_application_no: f.appNo.trim() || null,
      damage_observed_at: new Date(f.damageAt).toISOString(),
      damaged_area_acres: Number(f.acres),
      estimated_loss_pct: Number(f.pct),
      filed_by_helper: f.helper,
      submitted_locale: locale,
      consent_at: new Date().toISOString(),
      consent_version: CONSENT_VERSION,
    };
  }

  function validate(): string | null {
    if (!event) return t("list.unavailable");
    if (!f.name.trim() || !f.phone.trim() || !f.district || !f.village.trim()) return t("common.required");
    if (!/^\+?[0-9]{10,13}$/.test(f.phone.trim())) return t("form.phone");
    if (!f.damageAt) return t("form.damage_observed_at");
    if (!(Number(f.acres) > 0)) return t("form.damaged_area_acres");
    if (f.pct === "" || Number(f.pct) < 0 || Number(f.pct) > 100) return t("form.estimated_loss_pct");
    if (!photos.WIDE) return t("photo.kind.WIDE"); // WIDE is required (D3)
    if (!f.consent) return t("consent.required");
    return null;
  }

  async function persistDraft(payload: Record<string, unknown>): Promise<boolean> {
    try {
      if (!ids.current) {
        ids.current = { id: newClientId(), token: newUploadToken() };
      }
      // Freeze guard: once confirmed & sent, this report is immutable (D1).
      const current = await db.drafts.get(ids.current.id);
      if (current?.frozen) return true;
      const now = new Date().toISOString();
      await db.drafts.put({
        id: ids.current.id,
        eventId: event!.id,
        payload,
        token: ids.current.token,
        frozen: false,
        state: "draft",
        createdAt: now,
        updatedAt: now,
      });
      // Sync photo rows with the slot state; ids stay stable per slot.
      const captureSource =
        (sessionStorage.getItem("last-capture-source") as PhotoRow["captureSource"]) ?? "UNKNOWN";
      const keep = new Set<string>();
      for (const kind of SLOT_ORDER) {
        const p = photos[kind];
        if (!p) continue;
        const id = photoIds.current[kind]!;
        keep.add(id);
        const exif = exifRef.current[kind];
        const chosen = chooseLocation({
          exifLat: exif?.lat,
          exifLon: exif?.lon,
          device: getDeviceFix(),
        });
        await db.photos.put({
          id,
          reportId: ids.current.id,
          kind,
          blob: p.blob,
          clientSha256: p.sha,
          captureSource,
          state: "pending",
          locationSource: chosen.location_source,
          // EXIF-only values: absent EXIF leaves these undefined (D4 - the
          // device clock is never used to fill capturedAt).
          ...(exif?.capturedAt
            ? { capturedAt: exif.capturedAt, exifCapturedAt: exif.capturedAt }
            : {}),
          ...(chosen.lat != null ? { lat: chosen.lat } : {}),
          ...(chosen.lon != null ? { lon: chosen.lon } : {}),
          ...(chosen.accuracy_m != null ? { gpsAccuracyM: chosen.accuracy_m } : {}),
          ...(chosen.location_fix_at ? { locationFixAt: chosen.location_fix_at } : {}),
        } satisfies PhotoRow);
      }
      const stale = await db.photos.where("reportId").equals(ids.current.id).toArray();
      for (const row of stale) {
        if (!keep.has(row.id)) await db.photos.delete(row.id);
      }
      // A fix that arrived after the slot was filled, before submit.
      const fix = getDeviceFix();
      if (fix) {
        const rows = await db.photos.where("reportId").equals(ids.current.id).toArray();
        for (const row of rows) {
          if (!shouldBackfill(row)) continue;
          await db.photos.update(row.id, {
            lat: fix.latitude,
            lon: fix.longitude,
            gpsAccuracyM: fix.accuracy_m ?? undefined,
            locationFixAt: fix.location_fix_at,
            locationSource: "device",
          });
        }
      }
      return true;
    } catch (err) {
      const name = err instanceof DOMException ? err.name : "";
      setMessage(name === "QuotaExceededError" ? t("common.storage_full") : t("sync.error"));
      return false;
    }
  }

  async function onSaveDraft() {
    const err = validate();
    if (err) return setMessage(err);
    setBusy(true);
    try {
      if (await persistDraft(buildPayload())) {
        setMessage(t("common.saved"));
        emitToast(t("common.saved"));
      }
    } finally {
      setBusy(false);
    }
  }

  async function onReview() {
    const err = validate();
    if (err) return setMessage(err);
    setBusy(true);
    try {
      if (await persistDraft(buildPayload())) setReviewing(true);
    } finally {
      setBusy(false);
    }
  }

  function resetAll() {
    for (const p of Object.values(photos)) if (p) URL.revokeObjectURL(p.url);
    ids.current = null;
    photoIds.current = {};
    setPhotos({});
    setF(EMPTY);
    setMessage(null);
    setReviewing(false);
  }

  if (reviewing) {
    return (
      <ReviewScreen
        payload={buildPayload()}
        photos={photos}
        reportId={ids.current!.id}
        onBack={() => setReviewing(false)}
        onReset={resetAll}
        onPick={onPick}
        onRemove={onRemove}
      />
    );
  }

  const label = "block text-sm font-medium text-gray-800";
  const input =
    "mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-base focus:border-teal-600 focus:outline-none";
  const actionsDisabled = busy || !event;

  return (
    <section className="space-y-4">
      <h2 className="text-xl font-bold">{t("form.title")}</h2>
      {event && (
        <p className="rounded-md bg-gray-100 px-3 py-2 text-sm text-gray-700" data-testid="active-event">
          {eventLabel(event)}
        </p>
      )}
      {f.claim === "INSURED_PMFBY" && f.damageAt && !Number.isNaN(new Date(f.damageAt).getTime()) && (
        <GuidancePanel
          status={compute72hStatus(
            "INSURED_PMFBY",
            new Date(f.damageAt).toISOString(),
            null,
            new Date(),
          )}
          source="device"
          damageObservedAt={new Date(f.damageAt).toISOString()}
        />
      )}

      <section className="space-y-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
        <h3 className="text-sm font-bold text-teal-900">{t("form.section.farmer")}</h3>
        <div>
          <label className={label} htmlFor="f-name">{t("form.farmer_name")} *</label>
          <input id="f-name" className={input} value={f.name} onChange={(e) => set("name", e.target.value)} />
        </div>
        <div>
          <label className={label} htmlFor="f-phone">{t("form.phone")} *</label>
          <input
            id="f-phone"
            className={input}
            inputMode="tel"
            placeholder={t("form.ph.phone")}
            value={f.phone}
            onChange={(e) => set("phone", e.target.value)}
          />
        </div>
        <div>
          <label className={label} htmlFor="f-district">{t("form.district")} *</label>
          <select id="f-district" className={input} value={f.district} onChange={(e) => set("district", e.target.value)}>
            <option value="">—</option>
            {ODISHA_DISTRICTS.map((d) => (
              <option key={d.code} value={d.code}>{t(`district.${d.code}`)}</option>
            ))}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="f-village">{t("form.village")} *</label>
          <input id="f-village" className={input} value={f.village} onChange={(e) => set("village", e.target.value)} />
        </div>
        <div>
          <label className={label} htmlFor="f-survey">{t("form.survey_number")}</label>
          <input id="f-survey" className={input} value={f.survey} onChange={(e) => set("survey", e.target.value)} />
        </div>
        <div>
          <label className={label} htmlFor="f-tenure">{t("form.tenure")} *</label>
          <select id="f-tenure" className={input} value={f.tenure} onChange={(e) => set("tenure", e.target.value as FormState["tenure"])}>
            {(["OWNER", "TENANT", "SHARECROPPER"] as const).map((v) => (
              <option key={v} value={v}>{t(`tenure.${v}`)}</option>
            ))}
          </select>
        </div>
      </section>

      <section className="space-y-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
        <h3 className="text-sm font-bold text-teal-900">{t("form.section.crop")}</h3>
        <div>
          <label className={label} htmlFor="f-crop">{t("form.crop_type")} *</label>
          <select id="f-crop" className={input} value={f.crop} onChange={(e) => set("crop", e.target.value)}>
            {CROP_TYPES.map((c) => (<option key={c} value={c}>{t(`crop.${c}`)}</option>))}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="f-claim">{t("form.claim_type")} *</label>
          <select id="f-claim" className={input} value={f.claim} onChange={(e) => set("claim", e.target.value as FormState["claim"])}>
            <option value="INSURED_PMFBY">{t("claim.INSURED_PMFBY")}</option>
            <option value="UNINSURED_RELIEF">{t("claim.UNINSURED_RELIEF")}</option>
          </select>
        </div>
        <div>
          <label className={label} htmlFor="f-appno">{t("form.insurance_application_no")}</label>
          <input id="f-appno" className={input} value={f.appNo} onChange={(e) => set("appNo", e.target.value)} />
        </div>
        <div>
          <label className={label} htmlFor="f-damage">{t("form.damage_observed_at")} *</label>
          <input id="f-damage" type="datetime-local" className={input} value={f.damageAt}
            onChange={(e) => set("damageAt", e.target.value)} />
        </div>
        <div className="field-pair grid grid-cols-2 gap-3">
          <div>
            <label className={label} htmlFor="f-acres">{t("form.damaged_area_acres")} *</label>
            <input id="f-acres" type="number" step="0.01" min="0.01" className={input}
              placeholder={t("form.ph.acres")}
              value={f.acres} onChange={(e) => set("acres", e.target.value)} />
          </div>
          <div>
            <label className={label} htmlFor="f-pct">{t("form.estimated_loss_pct")} *</label>
            <input id="f-pct" type="number" step="1" min="0" max="100" className={input}
              placeholder={t("form.ph.pct")}
              value={f.pct} onChange={(e) => set("pct", e.target.value)} />
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.helper} onChange={(e) => set("helper", e.target.checked)} />
          {t("form.filed_by_helper")}
        </label>
      </section>

      <section className="space-y-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
        <h3 className="text-sm font-bold text-teal-900">{t("form.section.evidence")}</h3>
        {/* Photo slots: WIDE required, CLOSEUP + LANDMARK optional (D3: max 3). */}
        <div className="space-y-3">
          <p className={label}>{t("photo.title")}</p>
          <p className="text-xs leading-snug text-gray-600">{t("photo.hint")}</p>
          <p className="text-xs leading-snug text-gray-600">{t("photo.exif_note")}</p>
          {SLOT_ORDER.map((kind) => (
            <PhotoSlot
              key={kind}
              kind={kind}
              photo={photos[kind] ?? null}
              required={kind === "WIDE"}
              onPick={onPick}
              onRemove={onRemove}
            />
          ))}
        </div>

        {/* Consent v2: scrollable full notice, version recorded in the
            immutable creation payload (consent_at + consent_version). */}
        <div className="rounded-md border border-teal-700 bg-teal-50 p-3">
          <p className="text-sm font-semibold text-teal-950">{t("consent.version")}</p>
          <p className="mt-1 text-xs text-teal-900">{t("consent.scroll_hint")}</p>
          <div
            className="mt-2 max-h-40 overflow-y-auto rounded-md border border-gray-300 bg-white p-2 text-sm leading-relaxed text-gray-800"
            data-testid="consent-notice"
          >
            {t("consent.text")}
          </div>
          <label className="mt-2 flex min-h-11 items-start gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={f.consent}
              onChange={(e) => set("consent", e.target.checked)}
              className="mt-1"
            />
            <span>{t("consent.agree")}</span>
          </label>
        </div>
      </section>

      {message && <p className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-900">{message}</p>}

      <div className="flex gap-3">
        <button type="button" onClick={onSaveDraft} disabled={actionsDisabled}
          className="rounded-md border border-gray-400 px-4 py-2 font-semibold disabled:opacity-50">
          {t("common.save")}
        </button>
        <button type="button" onClick={onReview} disabled={actionsDisabled}
          className="flex-1 rounded-md bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-50">
          {t("review.title")}
        </button>
      </div>
    </section>
  );
}
