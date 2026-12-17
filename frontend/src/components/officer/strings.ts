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
} as const;
