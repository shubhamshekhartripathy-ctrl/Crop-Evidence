/** Intl formatting helpers with one hard rule:
 *
 *   SERVER timestamps are rendered in UTC and labelled as server time;
 *   DEVICE estimates are rendered in the device timezone and labelled
 *   "Based on device clock" (spec section 4 — never blur the two).
 */
import type { Locale } from "./i18n";

function toDate(value: string | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

/** Server UTC timestamp (receipt fields). Rendered with timeZone UTC. */
export function formatServerUtc(value: string | Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
    hour12: false,
  }).format(toDate(value));
}

/** Device-local time (capture times, drafts, intimation entry previews). */
export function formatDeviceTime(value: string | Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    hour12: false,
  }).format(toDate(value));
}

/** Damaged area in acres — locale-aware number, unit kept (spec field is acres). */
export function formatArea(acres: number, locale: Locale): string {
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(acres)} ac`;
}

/** Estimated loss percentage — locale-aware number. */
export function formatPct(pct: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(pct) + "%";
}
