/** API client. The upload token travels in X-Upload-Token - never in a URL. */

const API_BASE: string = import.meta.env.VITE_API_URL ?? "";

export interface ApiResult<T = unknown> {
  status: number;
  body: T | null;
  networkError: boolean;
}

async function toResult<T>(res: Response): Promise<ApiResult<T>> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body: body as T, networkError: false };
}

async function guarded<T>(fn: () => Promise<Response>): Promise<ApiResult<T>> {
  try {
    return await toResult<T>(await fn());
  } catch {
    return { status: 0, body: null, networkError: true };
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
  return guarded(() =>
    fetch(`${API_BASE}/api/v1/reports/${id}`, {
      method: "PUT",
      headers: { ...tokenHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  );
}

export function putPhoto(
  reportId: string,
  photoId: string,
  token: string,
  form: FormData,
): Promise<ApiResult> {
  return guarded(() =>
    fetch(`${API_BASE}/api/v1/reports/${reportId}/photos/${photoId}`, {
      method: "PUT",
      headers: tokenHeaders(token),
      body: form,
    }),
  );
}

export function putSubmit(
  reportId: string,
  token: string,
  photoIds: string[],
): Promise<ApiResult> {
  return guarded(() =>
    fetch(`${API_BASE}/api/v1/reports/${reportId}/submit`, {
      method: "POST",
      headers: { ...tokenHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify({ photo_ids: photoIds }),
    }),
  );
}

export function patchIntimation(
  reportId: string,
  token: string,
  body: { intimated_at: string; docket_number: string },
): Promise<ApiResult> {
  return guarded(() =>
    fetch(`${API_BASE}/api/v1/reports/${reportId}/intimation`, {
      method: "PATCH",
      headers: { ...tokenHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

export function fetchSummary(): Promise<ApiResult<Record<string, unknown>[]>> {
  return guarded(() => fetch(`${API_BASE}/api/v1/reports/summary`));
}

export function fetchActiveEvents(): Promise<ApiResult<Record<string, unknown>>> {
  return guarded(() => fetch(`${API_BASE}/api/v1/events/active`));
}
