import { useEffect, useState } from "react";
import {
  deleteReport,
  getReport,
  getRole,
  patchStatus,
  type ReportDetail,
} from "../../lib/officerApi";
import {
  ACTOR_LABELS,
  AUDIT_ACTION_LABELS,
  localeBadge,
  REVIEW_STATUS_LABELS,
  tEn,
  UI,
} from "./strings";

interface Props {
  reportId: string;
  onBack: () => void;
  /** Fired after a successful tombstone delete (list refreshes upstream). */
  onDeleted?: () => void;
}

/**
 * Report detail: full record (server decides masking), signed photo
 * thumbnails, review-status control, Phase-4B audit timeline + chain
 * badge, and the OFFICER-only tombstone delete (demo never sees it).
 */
export default function OfficerDetail({ reportId, onBack, onDeleted }: Props) {
  const [detail, setDetail] = useState<ReportDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // OFFICER-only control - demo sessions never render the button (the
  // server would 403 anyway; hiding it keeps the demo honest).
  const canDelete = getRole() === "OFFICER";

  useEffect(() => {
    let cancelled = false;
    void getReport(reportId).then((res) => {
      if (cancelled) return;
      if (res.status === 200 && res.body) {
        setDetail(res.body);
        setStatus(res.body.review_status);
      } else if (res.status === 410) {
        setError("This report has been deleted.");
      } else if (res.status === 401) {
        setError("Session expired — please sign in again.");
      } else {
        setError("Could not load the report.");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [reportId]);

  async function save() {
    setSaving(true);
    setSaved(false);
    const res = await patchStatus(reportId, status);
    setSaving(false);
    if (res.status === 200) {
      setSaved(true);
      setError(null);
    } else if (res.status === 410) {
      setError("This report has been deleted.");
    } else {
      setError("Could not save the review status.");
    }
  }

  async function doDelete() {
    setDeleting(true);
    const res = await deleteReport(reportId);
    setDeleting(false);
    if (res.status === 200) {
      setConfirming(false);
      onDeleted?.();
    } else if (res.status === 410) {
      setConfirming(false);
      setError("This report has already been deleted.");
    } else if (res.status === 401 || res.status === 403) {
      setConfirming(false);
      setError("Not permitted.");
    } else {
      setError(UI.deleteFailed);
    }
  }

  if (error && !detail) {
    return (
      <section className="space-y-4">
        <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-800" data-testid="detail-error">
          {error}
        </p>
        <button
          type="button"
          onClick={onBack}
          className="min-h-11 rounded-md border border-gray-400 px-4 py-2 font-semibold"
        >
          Back to list
        </button>
      </section>
    );
  }

  if (!detail) {
    return <p className="text-sm text-gray-600" data-testid="detail-loading">Loading…</p>;
  }

  const rows: Array<[string, string]> = [
    ["Farmer", detail.farmer_name],
    ["Phone", detail.phone],
    ["District", tEn(`district.${detail.district}`)],
    ["Village", detail.village],
    ["Survey no.", detail.survey_number ?? "—"],
    ["Tenure", tEn(`tenure.${detail.tenure}`)],
    ["Crop", tEn(`crop.${detail.crop_type}`)],
    ["Claim", tEn(`claim.${detail.claim_type}`)],
    ["Insurance app. no.", detail.insurance_application_no ?? "—"],
    ["Damage observed", new Date(detail.damage_observed_at).toLocaleString()],
    ["Damaged area (acres)", String(detail.damaged_area_acres)],
    ["Estimated loss", `${detail.estimated_loss_pct}%`],
    ["Reported in", localeBadge(detail.submitted_locale)],
    ["Submitted", detail.submitted_at ? new Date(detail.submitted_at).toLocaleString() : "—"],
    ["Received (server)", new Date(detail.received_at).toLocaleString()],
    ["Intimated at", detail.intimated_at ? new Date(detail.intimated_at).toLocaleString() : "—"],
    ["Docket", detail.docket_number ?? "—"],
    ["72h status", tEn(`window.${detail.window_72h_status}`)],
    ["Consent", `${detail.consent_version} @ ${new Date(detail.consent_at).toLocaleString()}`],
  ];

  return (
    <section className="space-y-4" data-testid="officer-detail">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          className="min-h-11 rounded-md border border-gray-400 px-4 py-2 font-semibold"
          data-testid="detail-back"
        >
          ← Back
        </button>
        <h2 className="text-xl font-bold text-gray-900">
          Report <span className="font-mono text-sm">{detail.id.slice(0, 8)}</span>
          {detail.is_seed && (
            <span className="ml-2 rounded bg-sky-100 px-2 py-0.5 text-xs font-bold text-sky-800">
              SAMPLE DATA
            </span>
          )}
        </h2>
        {canDelete && !confirming && (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="ml-auto min-h-11 rounded-md border border-rose-400 px-4 py-2 text-sm font-semibold text-rose-700"
            data-testid="delete-report"
          >
            {UI.deleteReport}
          </button>
        )}
        {canDelete && confirming && (
          <div
            role="dialog"
            aria-label={UI.deleteTitle}
            className="ml-auto rounded-md border border-rose-400 bg-rose-50 p-3"
            data-testid="delete-dialog"
          >
            <p className="text-sm font-bold text-rose-900">{UI.deleteTitle}</p>
            <p className="mt-1 text-xs text-rose-800">{UI.deleteBody}</p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="min-h-11 rounded-md border border-gray-400 bg-white px-3 py-1.5 text-sm font-semibold"
                data-testid="delete-cancel"
              >
                {UI.deleteCancel}
              </button>
              <button
                type="button"
                onClick={() => void doDelete()}
                disabled={deleting}
                className="min-h-11 rounded-md bg-rose-700 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
                data-testid="delete-confirm"
              >
                {deleting ? "Deleting…" : UI.deleteConfirm}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ---- review status control ---- */}
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-teal-700 bg-teal-50 p-3">
        <label className="text-sm font-medium text-teal-950">
          Review status
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setSaved(false);
            }}
            className="mt-1 block min-h-11 rounded-md border border-gray-300 bg-white px-2 py-1.5"
            data-testid="status-select"
          >
            {Object.entries(REVIEW_STATUS_LABELS).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || status === detail.review_status}
          className="min-h-11 rounded-md bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-50"
          data-testid="status-save"
        >
          {saving ? "Saving…" : "Save"}
        </button>
        {saved && (
          <span className="text-sm font-semibold text-green-800" data-testid="status-saved">
            Saved ✓
          </span>
        )}
        {error && (
          <span role="alert" className="text-sm font-semibold text-rose-800" data-testid="detail-error">
            {error}
          </span>
        )}
      </div>

      {/* ---- fields ---- */}
      <dl className="divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 px-3 py-2">
            <dt className="text-gray-600">{k}</dt>
            <dd className="text-right font-medium text-gray-900">{v}</dd>
          </div>
        ))}
      </dl>

      {/* ---- photos (signed URLs, short-lived) ---- */}
      <div className="space-y-2">
        <h3 className="font-bold text-gray-900">Photos ({detail.photos.length})</h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {detail.photos.map((p) => (
            <figure key={p.id} className="rounded-lg border border-gray-200 bg-white p-2">
              <img
                src={p.url}
                alt={`${p.kind} photo`}
                className="aspect-[4/3] w-full rounded object-cover"
                loading="lazy"
              />
              <figcaption className="mt-1 text-xs text-gray-600">
                <span className="font-semibold">{tEn(`photo.kind.${p.kind}`)}</span> ·{" "}
                {tEn(`capture.${p.capture_source}`)}
                <br />
                <span className="font-mono">sha {p.server_sha256.slice(0, 16)}…</span>
              </figcaption>
            </figure>
          ))}
          {detail.photos.length === 0 && (
            <p className="text-sm text-gray-500">No photos on this report.</p>
          )}
        </div>
      </div>

      {/* ---- audit timeline + chain-integrity badge ---- */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="font-bold text-gray-900">{UI.auditTrail}</h3>
          <span
            className={
              detail.audit_chain_valid
                ? "rounded-full bg-green-100 px-3 py-1 text-xs font-bold text-green-800"
                : "rounded-full bg-rose-100 px-3 py-1 text-xs font-bold text-rose-800"
            }
            data-testid="chain-badge"
            role="status"
          >
            {detail.audit_chain_valid
              ? `✓ ${UI.chainValid}`
              : `✗ ${UI.chainBroken}`}
          </span>
        </div>
        <ol className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white text-sm">
          {detail.audit_events.map((e) => (
            <li
              key={e.seq}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
              data-testid="audit-event"
            >
              <span className="font-mono text-xs text-gray-500">#{e.seq}</span>
              <span className="font-semibold text-gray-900">
                {AUDIT_ACTION_LABELS[e.action] ?? e.action}
              </span>
              <span className="text-gray-600">
                {ACTOR_LABELS[e.actor] ?? e.actor}
              </span>
              <time className="ml-auto text-xs text-gray-500">
                {new Date(e.created_at).toUTCString()}
              </time>
              <span
                className="font-mono text-xs text-gray-400"
                title={e.hash}
              >
                {e.hash.slice(0, 12)}…
              </span>
            </li>
          ))}
          {detail.audit_events.length === 0 && (
            <li className="px-3 py-2 text-sm text-gray-500">
              No audit events recorded.
            </li>
          )}
        </ol>
      </div>
    </section>
  );
}
