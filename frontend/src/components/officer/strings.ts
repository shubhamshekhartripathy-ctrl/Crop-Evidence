/** English-only strings for the officer console (guardrail 1).
 *
 * These deliberately do NOT live in `src/i18n/*.json`: the catalog parity
 * test requires en/hi/or to carry identical key sets, and officer strings
 * must never be translated into hi/or anyway. The console reads `en.json`
 * directly for canonical labels (districts, crops, window states) so it
 * always shows English regardless of the farmer's locale.
 */
import en from "../../i18n/en.json";

const dict = en as unknown as Record<string, string>;

/** English label lookup straight from the en catalog (no i18n context). */
export function tEn(key: string): string {
  return dict[key] ?? key;
}

export const REVIEW_STATUS_LABELS: Record<string, string> = {
  PENDING: "Pending",
  REVIEWED: "Reviewed",
  NEEDS_FOLLOWUP: "Needs follow-up",
};

export const LOCALE_BADGES: Record<string, string> = {
  en: "EN",
  hi: "HI",
  or: "OR",
};

export function localeBadge(code: string): string {
  return LOCALE_BADGES[code] ?? code.toUpperCase();
}

/** Audit action labels for the detail timeline (server enums -> English). */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  REPORT_CREATED: "Report created",
  REPORT_SUBMITTED: "Report submitted",
  INTIMATION_RECORDED: "Intimation recorded",
  STATUS_UPDATED: "Review status updated",
  REPORT_REDACTED: "Report redacted (tombstone)",
};

export const ACTOR_LABELS: Record<string, string> = {
  FARMER: "Farmer",
  OFFICER: "Officer",
  SYSTEM: "System",
};

/** UI copy for Phase 4B controls (still English-only, guardrail 1). */
export const UI = {
  tabTable: "Table",
  tabMap: "Map",
  exportCsv: "Export CSV",
  exportFailed: "Export failed.",
  emptyFilters: "No reports match these filters.",
  emptyNone: "No reports yet.",
  clearFilters: "Clear filters",
  deleteReport: "Delete report",
  deleteTitle: "Delete this report?",
  deleteBody:
    "The record is permanently redacted and its photos are removed. This cannot be undone.",
  deleteCancel: "Cancel",
  deleteConfirm: "Delete permanently",
  deleteFailed: "Delete failed.",
  deleted: "Report deleted.",
  auditTrail: "Audit trail",
  chainValid: "Chain verified",
  chainBroken: "Chain broken",
  mapNote: "Showing up to 100 reports from the current filter.",
  mapEmpty: "No reports to plot.",
  sourceGps: "Photo GPS",
  sourceCentroid: "District centroid",
  // ---- phase 5: trust signals (advisory - never a verdict) ----
  trustSignals: "Trust signals (advisory)",
  trustDisclaimer:
    "Advisory only — these signals never reject a report automatically and are not a fraud score. Every flag can fire for legitimate reasons.",
  trustLegitReasons:
    "Legitimate causes: travel for work, photographing a relative's field, stale GPS, WhatsApp or budget phones stripping EXIF, or a device clock difference.",
  trustEmpty: "No advisory flags on this report.",
  trustFlagCount: (n: number) => `${n} advisory flag${n === 1 ? "" : "s"}`,
  flagTimeBefore: "EXIF capture time precedes the reported damage time",
  flagTimeLate: "EXIF capture time is unusually long after the reported damage",
  flagTimeMissing: "No EXIF timestamp (common — budget phones and WhatsApp strip EXIF)",
  flagDistrictFar: "Photo GPS is far from the claimed district",
  flagOutsideOdisha: "Photo GPS falls outside Odisha",
  flagLowEntropy:
    "Near-uniform image (blank or washed-out frame) — informational only, never counted and skipped on both sides of duplicate matching",
  crossPhotoFlag: (km: number) => `Photos are ${km} km apart (flag over 2 km)`,
  crossPhotoOk: (km: number) => `Photos within ${km} km of each other`,
  duplicatesTitle: "Possible duplicate photos",
  duplicatesEmpty: "No near-identical photos on other reports.",
  duplicatesHint:
    "dHash Hamming distance ≤ 6 of 64 bits. Compare side by side before concluding anything — recompressed copies of the same scene are common.",
  duplicateOf: "Match on another report",
  duplicateMasked: "Report reference hidden (demo)",
  // ---- phase 5: flood signal ----
  floodSignal: "Flood signal",
  floodOutsideNote:
    "OUTSIDE_FLOOD_ZONE never counts against a farmer — SAR misses shallow, receded and canopy-inundated water.",
  floodLegend: {
    INSIDE_FLOOD_ZONE: "Inside flood zone",
    NEAR_FLOOD_ZONE: "Near flood zone (≤ 500 m)",
    OUTSIDE_FLOOD_ZONE: "Outside flood zone",
    NO_GPS: "No GPS in photos",
    NO_FLOOD_LAYER: "No flood layer for this event",
  } as Record<string, string>,
  // ---- phase 5: map overlay ----
  mapFloodToggle: "Flood zones",
  sampleBadge: "SAMPLE DATA",
  mapNoZones: "No flood zones for the active event.",
  mapZonesError: "Flood layer unavailable.",
  clockSkewWarning:
    "This phone's clock differed from the server by more than 5 minutes when the report was sent. Times on the report may not match the server.",
  metadataStripped: "Photo metadata was removed before storage.",
} as const;
