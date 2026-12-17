/** Officer API client — bearer JWT in sessionStorage, English-only console.
 *
 * Deliberately separate from `api.ts` (the farmer sync client): officer calls
 * never touch the outbox, and the upload-token header never appears here.
 * Zero secrets live in the frontend — only the short-lived (60 min) JWT.
 */

const TOKEN_KEY = "crop-officer-jwt";

export function getToken(): string | null {
  try {
    return window.sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string): void {
  try {
    window.sessionStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* private mode: token stays in memory for this page only */
  }
}

export function clearToken(): void {
  try {
    window.sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export type OfficerRole = "OFFICER" | "DEMO_OFFICER";

/** Role decoded from the JWT payload (claims are readable by design - the
 * secret is server-side only). Used to hide OFFICER-only controls
 * (Delete / Export) from DEMO_OFFICER sessions; null fails closed. */
export function getRole(): OfficerRole | null {
  const token = getToken();
  if (!token) return null;
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(b64)) as { role?: string };
    return payload.role === "OFFICER" || payload.role === "DEMO_OFFICER"
      ? payload.role
      : null;
  } catch {
    return null;
  }
}

export interface ApiRes<T> {
  status: number; // 0 = network failure
  body: T | null;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<ApiRes<T>> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  try {
    const res = await fetch(path, { ...init, headers });
    if (res.status === 401) clearToken(); // expired/invalid -> login screen
    let body: T | null = null;
    try {
      body = (await res.json()) as T;
    } catch {
      body = null;
    }
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

export interface TokenOut {
  access_token: string;
  token_type: string;
  role: string;
  expires_in: number;
}

export function login(username: string, password: string): Promise<ApiRes<TokenOut>> {
  return request<TokenOut>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
}

export function demoLogin(): Promise<ApiRes<TokenOut>> {
  return request<TokenOut>("/api/v1/auth/demo-login", { method: "POST" });
}

export interface ReportListItem {
  id: string;
  farmer_name: string;
  phone: string;
  district: string;
  crop_type: string;
  claim_type: string;
  tenure: string;
  review_status: string;
  submitted_locale: string;
  submitted_at: string | null;
  received_at: string;
  photo_count: number;
  has_photo: boolean;
  window_72h_status: string;
  is_seed: boolean;
  map_lat: number | null;
  map_lon: number | null;
}

export interface ReportListOut {
  items: ReportListItem[];
  total: number;
  page: number;
  page_size: number;
}

export interface ReportPhoto {
  id: string;
  kind: string;
  capture_source: string;
  captured_at: string | null;
  client_sha256: string;
  server_sha256: string;
  location_lat: number | null;
  location_lon: number | null;
  url: string;
}

/** One hash-chained audit row from GET /reports/{id} (Phase 4B). */
export interface AuditEventOut {
  seq: number;
  actor: string;
  action: string;
  details: Record<string, unknown>;
  created_at: string;
  prev_hash: string;
  hash: string;
}

export interface ReportDetail extends ReportListItem {
  village: string;
  survey_number: string | null;
  insurance_application_no: string | null;
  damage_observed_at: string;
  damaged_area_acres: number;
  estimated_loss_pct: number;
  filed_by_helper: boolean;
  consent_version: string;
  consent_at: string;
  intimated_at: string | null;
  docket_number: string | null;
  photos: ReportPhoto[];
  audit_events: AuditEventOut[];
  audit_chain_valid: boolean;
}

export interface ListParams {
  district?: string;
  crop_type?: string;
  claim_type?: string;
  review_status?: string;
  include_incomplete?: boolean;
  page?: number;
  page_size?: number;
}

export function listReports(params: ListParams = {}): Promise<ApiRes<ReportListOut>> {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "" || value === false) continue;
    qs.set(key, String(value));
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request<ReportListOut>(`/api/v1/reports${suffix}`);
}

export function getReport(id: string): Promise<ApiRes<ReportDetail>> {
  return request<ReportDetail>(`/api/v1/reports/${id}`);
}

export function patchStatus(
  id: string,
  review_status: string,
): Promise<ApiRes<{ id: string; review_status: string }>> {
  return request<{ id: string; review_status: string }>(`/api/v1/reports/${id}/status`, {
    method: "PATCH",
    body: JSON.stringify({ review_status }),
  });
}

/** Tombstone delete (OFFICER only - the server answers 403 for demo). */
export function deleteReport(
  id: string,
): Promise<ApiRes<{ id: string; status: string }>> {
  return request<{ id: string; status: string }>(`/api/v1/reports/${id}`, {
    method: "DELETE",
  });
}

/** Authenticated CSV export -> raw blob (server: OFFICER only, demo 403). */
export async function exportCsv(
  params: ListParams = {},
): Promise<{ status: number; blob: Blob | null }> {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "" || value === false) continue;
    qs.set(key, String(value));
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const res = await fetch(`/api/v1/reports/export.csv${suffix}`, { headers });
    if (res.status === 401) clearToken();
    return { status: res.status, blob: res.ok ? await res.blob() : null };
  } catch {
    return { status: 0, blob: null };
  }
}
