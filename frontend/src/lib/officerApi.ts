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
  /** Masked to null when the server hides a sample-only verdict. */
  flood_signal?: string | null;
  /** Phase 5: photos with countable advisory trust flags (EXIF missing never counts). */
  trust_flag_count: number;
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
  /** Phase 5: advisory flags stored at upload ({} when clean). */
  trust_flags: PhotoTrustFlags;
}

/** Advisory trust flags stored per photo at upload (phase 5). */
export interface PhotoTrustFlags {
  time?: "CAPTURED_BEFORE_DAMAGE" | "CAPTURED_MUCH_LATER" | "EXIF_MISSING";
  district_km?: number;
  district_far?: boolean;
  outside_odisha?: boolean;
  /** Phase 6: near-flat dHash — informational only, never counted. */
  low_entropy?: boolean;
  metadata_stripped?: boolean;
}

export type FloodSignal =
  | "INSIDE_FLOOD_ZONE"
  | "NEAR_FLOOD_ZONE"
  | "OUTSIDE_FLOOD_ZONE"
  | "NO_GPS"
  | "NO_FLOOD_LAYER";

/** Near-identical photo (dHash Hamming <= 6) on ANOTHER report (phase 5). */
export interface DuplicateMatch {
  /** null + masked=true for DEMO_OFFICER (P5-6). */
  report_id: string | null;
  masked: boolean;
  photo_id: string;
  kind: string;
  hamming: number;
  distance_km: number | null;
  thumb_url: string;
  captured_at: string | null;
}

/** Detail-view trust block: advisory only, human review, never a score. */
export interface TrustInfo {
  cross_photo_distance_km: number | null;
  cross_photo_flag: boolean;
  duplicates: DuplicateMatch[];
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
  /** Phase 5: flood signal (first submit, event-scoped) + trust block. */
  flood_signal: FloodSignal | null;
  clock_skew_ms?: number | null;
  trust: TrustInfo;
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

// ------------------------------------------------- phase 5: flood layer

/** Active events (public endpoint; officer client may call it too). */
export interface ActiveEventsOut {
  events: Array<{ id: string; name: string; region: string; starts_at: string; is_active: boolean }>;
  flood: unknown;
}

export function getActiveEvents(): Promise<ApiRes<ActiveEventsOut>> {
  return request<ActiveEventsOut>("/api/v1/events/active");
}

/** GeoJSON layer for one event (officer JWT; DEMO allowed - synthetic data). */
export interface FloodZoneCollection {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    id: string;
    properties: {
      id: string;
      name: string;
      source: string;
      is_sample: boolean;
      event_id: string;
    };
    geometry: unknown;
  }>;
  metadata: {
    event_id: string;
    event_name: string;
    zone_count: number;
    is_sample: boolean;
    sources: string[];
    note: string;
  };
}

export function getFloodZones(eventId: string): Promise<ApiRes<FloodZoneCollection>> {
  return request<FloodZoneCollection>(`/api/v1/events/${eventId}/flood-zones`);
}

/**
 * Fallback when GET /events/active is unreachable: the Kharif-2026 seed
 * event id (same constant the backend migrations seed). The map degrades
 * to "no overlay" rather than failing to render.
 */
export const SEED_EVENT_ID_FALLBACK = "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b";
