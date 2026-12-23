/** API client. The upload token travels in X-Upload-Token - never in a URL.
 *
 * Phase 6 additions (all zero-cost without `?demo=1`):
 * - `fireDemoFault` short-circuit in `guardedReq` (simulated offline/503);
 * - an IN-MEMORY `lastRequest` slot for the Duplicate Resend demo button
 *   (never localStorage/IndexedDB; only `PUT /reports/{id}` and
 *   `POST /reports/{id}/submit` are recorded; cleared by `wipeLocalData`).
 */
import { fireDemoFault } from "./demoHooks";

const API_BASE: string = import.meta.env.VITE_API_URL ?? "";

export interface ApiResult<T = unknown> {
  status: number;
  body: T | null;
  networkError: boolean;
  /** Delta-seconds Retry-After, or null when the header is missing or an HTTP-date. */
  retryAfterMs: number | null;
}

/** Recorded mutating request for the demo Duplicate Resend control.
 *  IN-MEMORY ONLY - never persisted (phase 6 fix 4). */
export interface LastRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  /** Request body as sent (JSON text), when present. */
  body: string | null;
  /** The ORIGINAL response body - the resend proves byte-identical receipt. */
  responseBody: string | null;
  at: number;
}

let lastRequest: LastRequest | null = null;

export function getLastRequest(): LastRequest | null {
  return lastRequest;
}

/** Called by wipeLocalData(): a wipe must clear every local trace. */
export function clearLastRequest(): void {
  lastRequest = null;
}

async function guardedReq<T>(
  url: string,
  init: RequestInit = {},
  record: boolean = false,
): Promise<ApiResult<T>> {
  // Demo fault injection: null (pass-through) unless ?demo=1 registered a hook.
  const fault = fireDemoFault({ url, method: init.method ?? "GET" });
  if (fault?.kind === "offline") {
    return { status: 0, body: null, networkError: true, retryAfterMs: null };
  }
  if (fault?.kind === "status503") {
    return {
      status: 503,
      body: { detail: "simulated 503 (demo)" } as T,
      networkError: false,
      retryAfterMs: null,
    };
  }
  try {
    const res = await fetch(url, init);
    const bodyText = await res.text();
    if (record) {
      // In-memory only; restricted to the two idempotent farmer mutations
      // the Duplicate Resend demo control is allowed to re-dispatch.
      lastRequest = {
        method: init.method ?? "GET",
        url,
        headers: { ...((init.headers as Record<string, string> | undefined) ?? {}) },
        body: typeof init.body === "string" ? init.body : null,
        responseBody: bodyText,
        at: Date.now(),
      };
    }
    let body: unknown = null;
    try {
      body = JSON.parse(bodyText);
    } catch {
      body = null;
    }
    return {
      status: res.status,
      body: body as T,
      networkError: false,
      retryAfterMs: parseRetryAfterMs(res.headers.get("Retry-After")),
    };
  } catch {
    return { status: 0, body: null, networkError: true, retryAfterMs: null };
  }
}

/** Delta-seconds only. An HTTP-date is ignored so the caller uses backoff. */
export function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const seconds = Number(trimmed);
  return Number.isFinite(seconds) ? seconds * 1000 : null;
}

function clientTimeHeader(extra: Record<string, string> = {}): Record<string, string> {
  return { ...extra, "X-Client-Time": new Date().toISOString() };
}

/** Demo Duplicate Resend: re-dispatch the recorded request verbatim and
 *  compare the response body byte-for-byte with the original (server
 *  idempotency proof). Returns null when nothing has been recorded. */
export interface ResendResult {
  status: number;
  bodyText: string;
  identical: boolean;
}

export async function resendLastRequest(): Promise<ResendResult | null> {
  if (!lastRequest) return null;
  const { method, url, headers, body, responseBody } = lastRequest;
  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body ?? undefined,
    });
    const bodyText = await res.text();
    return {
      status: res.status,
      bodyText,
      identical: responseBody !== null && bodyText === responseBody,
    };
  } catch {
    return { status: 0, bodyText: "", identical: false };
  }
}

function tokenHeaders(token: string): Record<string, string> {
  return { "X-Upload-Token": token };
}

export function putReport(
  id: string,
  token: string,
  payload: Record<string, unknown>,
): Promise<ApiResult> {
  // record=true: idempotent PUT /reports/{id} is a Duplicate Resend target.
  return guardedReq(
    `${API_BASE}/api/v1/reports/${id}`,
    {
      method: "PUT",
      headers: clientTimeHeader({ ...tokenHeaders(token), "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    },
    true,
  );
}

export function putPhoto(
  reportId: string,
  photoId: string,
  token: string,
  form: FormData,
): Promise<ApiResult> {
  return guardedReq(`${API_BASE}/api/v1/reports/${reportId}/photos/${photoId}`, {
    method: "PUT",
    headers: clientTimeHeader(tokenHeaders(token)),
    body: form,
  });
}

export function putSubmit(
  reportId: string,
  token: string,
  photoIds: string[],
): Promise<ApiResult> {
  // record=true: idempotent POST .../submit is the second Resend target.
  return guardedReq(
    `${API_BASE}/api/v1/reports/${reportId}/submit`,
    {
      method: "POST",
      headers: clientTimeHeader({ ...tokenHeaders(token), "Content-Type": "application/json" }),
      body: JSON.stringify({ photo_ids: photoIds }),
    },
    true,
  );
}

export function patchIntimation(
  reportId: string,
  token: string,
  body: { intimated_at: string; docket_number: string },
): Promise<ApiResult> {
  return guardedReq(`${API_BASE}/api/v1/reports/${reportId}/intimation`, {
    method: "PATCH",
    headers: { ...tokenHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function fetchSummary(): Promise<ApiResult<Record<string, unknown>[]>> {
  return guardedReq(`${API_BASE}/api/v1/reports/summary`);
}

export function fetchActiveEvents(): Promise<ApiResult<Record<string, unknown>>> {
  return guardedReq(`${API_BASE}/api/v1/events/active`);
}
