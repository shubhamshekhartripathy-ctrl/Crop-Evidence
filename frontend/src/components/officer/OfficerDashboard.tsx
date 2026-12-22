import { useCallback, useEffect, useRef, useState } from "react";
import { CROP_TYPES, ODISHA_DISTRICTS } from "../../data/districts";
import {
  exportCsv,
  getRole,
  listReports,
  type ReportListItem,
} from "../../lib/officerApi";
import OfficerDetail from "./OfficerDetail";
import { localeBadge, REVIEW_STATUS_LABELS, tEn, UI } from "./strings";

const PAGE_SIZE = 20;

interface Props {
  /** Shell feeds rows to the lazy map tab. While the map is open the
   * 100-row fetch below owns that feed (phase 5 note #1); the table keeps
   * its own page-size-20 state untouched. */
  onRowsChange?: (rows: ReportListItem[]) => void;
  /** True while the Map tab is visible - triggers the 100-row sync. */
  mapActive?: boolean;
}

const EMPTY_FILTERS = {
  district: "",
  crop_type: "",
  claim_type: "",
  review_status: "",
  include_incomplete: false,
};

/**
 * Paginated table + filters. Every enum renders through English labels
 * (`tEn`/`REVIEW_STATUS_LABELS`) - never raw codes. Phones come back from
 * the server already masked; the UI just displays what the API returns.
 */
export default function OfficerDashboard({ onRowsChange, mapActive = false }: Props) {
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<ReportListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  // Bumped after a delete so the list refetches without touching filters.
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await listReports({ ...filters, page, page_size: PAGE_SIZE });
    if (res.status === 200 && res.body) {
      setItems(res.body.items);
      setTotal(res.body.total);
    } else if (res.status === 401) {
      setError("Session expired — please sign in again.");
    } else {
      setError("Could not load reports.");
    }
    setLoading(false);
  }, [filters, page, version]);

  useEffect(() => {
    void load();
  }, [load]);

  // Keep the latest onRowsChange in a ref so the effects below never
  // re-run (or loop) just because the parent re-created its callback.
  const onRowsRef = useRef(onRowsChange);
  useEffect(() => {
    onRowsRef.current = onRowsChange;
  }, [onRowsChange]);

  // Table rows feed the shell's map tab - but only while the map is CLOSED
  // (while it is open, the 100-row fetch below owns the feed).
  useEffect(() => {
    if (!mapActive) onRowsRef.current?.(items);
  }, [items, mapActive]);

  // Phase 5 note #1: when the map opens, fetch up to 100 rows matching the
  // CURRENT filters (page 1) so the overlay and caption agree - never the
  // table's page-1 20 rows. Filters changing while open re-fetches.
  useEffect(() => {
    if (!mapActive) return;
    let cancelled = false;
    void (async () => {
      const res = await listReports({ ...filters, page: 1, page_size: 100 });
      if (cancelled) return;
      if (res.status === 200 && res.body) {
        onRowsRef.current?.(res.body.items);
      }
      // On failure keep whatever rows the table last provided (map shows them).
    })();
    return () => {
      cancelled = true;
    };
  }, [mapActive, filters]);

  if (selectedId) {
    return (
      <OfficerDetail
        reportId={selectedId}
        onBack={() => setSelectedId(null)}
        onDeleted={() => {
          setSelectedId(null);
          setVersion((v) => v + 1);
        }}
      />
    );
  }

  // OFFICER-only controls (server enforces 403; the UI just hides them).
  const canFull = getRole() === "OFFICER";

  async function doExport() {
    setExporting(true);
    setError(null);
    const res = await exportCsv({ ...filters });
    setExporting(false);
    if (res.status === 200 && res.blob) {
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `crop-reports-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } else if (res.status === 403) {
      setError("Export is not available for this role.");
    } else {
      setError(UI.exportFailed);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  function setFilter(key: keyof typeof EMPTY_FILTERS, value: string | boolean) {
    setFilters((f) => ({ ...f, [key]: value }));
    setPage(1); // filters reset paging - stale page numbers lie about totals
  }

  const selectClass = "min-h-11 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm";

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-bold text-gray-900">Reports</h2>
        {canFull && (
          <button
            type="button"
            onClick={() => void doExport()}
            disabled={exporting}
            className="min-h-11 rounded-md border border-teal-700 px-4 py-1.5 text-sm font-semibold text-teal-800 disabled:opacity-50"
            data-testid="export-csv"
          >
            {exporting ? "Exporting…" : UI.exportCsv}
          </button>
        )}
      </div>

      {/* ---- filters ---- */}
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-gray-200 bg-white p-3">
        <label className="text-sm font-medium">
          District
          <select
            value={filters.district}
            onChange={(e) => setFilter("district", e.target.value)}
            className={`${selectClass} mt-1 block`}
            data-testid="filter-district"
          >
            <option value="">All districts</option>
            {ODISHA_DISTRICTS.map((d) => (
              <option key={d.code} value={d.code}>
                {tEn(`district.${d.code}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm font-medium">
          Crop
          <select
            value={filters.crop_type}
            onChange={(e) => setFilter("crop_type", e.target.value)}
            className={`${selectClass} mt-1 block`}
            data-testid="filter-crop"
          >
            <option value="">All crops</option>
            {CROP_TYPES.map((c) => (
              <option key={c} value={c}>
                {tEn(`crop.${c}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm font-medium">
          Claim
          <select
            value={filters.claim_type}
            onChange={(e) => setFilter("claim_type", e.target.value)}
            className={`${selectClass} mt-1 block`}
            data-testid="filter-claim"
          >
            <option value="">All claims</option>
            <option value="INSURED_PMFBY">{tEn("claim.INSURED_PMFBY")}</option>
            <option value="UNINSURED_RELIEF">{tEn("claim.UNINSURED_RELIEF")}</option>
          </select>
        </label>
        <label className="text-sm font-medium">
          Review status
          <select
            value={filters.review_status}
            onChange={(e) => setFilter("review_status", e.target.value)}
            className={`${selectClass} mt-1 block`}
            data-testid="filter-status"
          >
            <option value="">Any status</option>
            {Object.entries(REVIEW_STATUS_LABELS).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label
          className="flex min-h-11 items-center gap-2 text-sm font-medium"
          data-testid="filter-incomplete-label"
        >
          <input
            type="checkbox"
            checked={filters.include_incomplete}
            onChange={(e) => setFilter("include_incomplete", e.target.checked)}
            className="h-5 w-5"
            data-testid="filter-incomplete"
          />
          Include incomplete
        </label>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-md bg-rose-50 px-3 py-2 text-sm font-medium text-rose-800"
          data-testid="list-error"
        >
          {error}
        </p>
      )}

      {/* ---- table ---- */}
      <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase tracking-wide text-gray-600">
            <tr>
              <th className="px-3 py-2">Report</th>
              <th className="px-3 py-2">District</th>
              <th className="px-3 py-2">Crop</th>
              <th className="px-3 py-2">Claim</th>
              <th className="px-3 py-2">Review</th>
              <th className="px-3 py-2">72h</th>
              <th className="px-3 py-2">Lang</th>
              <th className="px-3 py-2">Received</th>
              <th className="px-3 py-2">Photos</th>
              <th className="px-3 py-2" aria-label="Open" />
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {items.map((r) => (
              <tr key={r.id} className="hover:bg-teal-50" data-testid="report-row">
                <td className="px-3 py-2 font-mono text-xs">
                  {r.id.slice(0, 8)}
                  {r.trust_flag_count > 0 && (
                    <span
                      className="ml-1 rounded-full bg-amber-100 px-1.5 py-0.5 font-sans text-[10px] font-bold text-amber-800"
                      data-testid="trust-badge"
                      title="Advisory trust flags (human review only)"
                    >
                      ⚑{r.trust_flag_count}
                    </span>
                  )}
                </td>
                <td className="px-3 py-2">{tEn(`district.${r.district}`)}</td>
                <td className="px-3 py-2">{tEn(`crop.${r.crop_type}`)}</td>
                <td className="px-3 py-2">{tEn(`claim.${r.claim_type}`)}</td>
                <td className="px-3 py-2">
                  {REVIEW_STATUS_LABELS[r.review_status] ?? r.review_status}
                </td>
                <td className="px-3 py-2">{tEn(`window.${r.window_72h_status}`)}</td>
                <td className="px-3 py-2">
                  <span
                    className="rounded bg-gray-200 px-1.5 py-0.5 text-xs font-bold text-gray-700"
                    data-testid="locale-badge"
                  >
                    {localeBadge(r.submitted_locale)}
                  </span>
                </td>
                <td className="px-3 py-2 text-xs text-gray-600">
                  {r.submitted_at ? new Date(r.submitted_at).toLocaleString() : "draft"}
                </td>
                <td className="px-3 py-2">{r.photo_count}</td>
                <td className="px-3 py-2 text-right">
                  <button
                    type="button"
                    onClick={() => setSelectedId(r.id)}
                    className="min-h-11 rounded-md bg-teal-700 px-3 py-1 text-xs font-semibold text-white"
                    data-testid={`open-${r.id}`}
                  >
                    Open
                  </button>
                </td>
              </tr>
            ))}

          </tbody>
        </table>
      </div>

      {!loading && items.length === 0 && (
        <div
          className="rounded-lg border border-gray-200 bg-white p-6 text-center"
          data-testid="officer-empty"
        >
          <p className="text-sm text-gray-600">
            {filters.district || filters.crop_type || filters.claim_type || filters.review_status || filters.include_incomplete
              ? UI.emptyFilters
              : UI.emptyNone}
          </p>
          {(filters.district || filters.crop_type || filters.claim_type || filters.review_status || filters.include_incomplete) && (
            <button
              type="button"
              data-testid="officer-clear-filters"
              onClick={() => {
                setFilters(EMPTY_FILTERS);
                setPage(1);
              }}
              className="mt-3 min-h-11 rounded-md border border-gray-400 bg-white px-4 py-2 text-sm font-semibold"
            >
              {UI.clearFilters}
            </button>
          )}
        </div>
      )}

      {/* ---- pagination ---- */}
      <div className="flex items-center justify-between text-sm">
        <span data-testid="page-summary">
          {total} report{total === 1 ? "" : "s"} · page {page} of {totalPages}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1 || loading}
            className="min-h-11 rounded-md border border-gray-400 px-4 py-1.5 font-semibold disabled:opacity-40"
            data-testid="page-prev"
          >
            Previous
          </button>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages || loading}
            className="min-h-11 rounded-md border border-gray-400 px-4 py-1.5 font-semibold disabled:opacity-40"
            data-testid="page-next"
          >
            Next
          </button>
        </div>
      </div>
    </section>
  );
}
