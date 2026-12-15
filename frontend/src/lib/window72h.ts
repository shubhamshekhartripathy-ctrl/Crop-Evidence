/**
 * Client mirror of backend/app/domain.py - the computed 72-hour window.
 * Pure function with an injected `now` so Vitest can pin the clock.
 *
 * Offline this uses the DEVICE clock - the UI must label the result
 * "Based on device clock" (spec section 4). The server recomputes with UTC.
 */

export type Window72hStatus =
  | "NOT_APPLICABLE"
  | "REPORTED_IN_TIME"
  | "REPORTED_LATE"
  | "STILL_OPEN"
  | "PASSED";

const DEADLINE_MS = 72 * 60 * 60 * 1000;

function toMs(value: string | Date): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

export function compute72hStatus(
  claimType: string,
  damageObservedAt: string | Date,
  intimatedAt: string | Date | null,
  now: Date,
): Window72hStatus {
  if (claimType === "UNINSURED_RELIEF") return "NOT_APPLICABLE";

  const deadline = toMs(damageObservedAt) + DEADLINE_MS;
  if (intimatedAt !== null && intimatedAt !== undefined) {
    return toMs(intimatedAt) <= deadline ? "REPORTED_IN_TIME" : "REPORTED_LATE";
  }
  return now.getTime() <= deadline ? "STILL_OPEN" : "PASSED";
}
