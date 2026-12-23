/** Offline outbox sync runner (spec section 8) - Phase 2 hardening.

* Strict per-report dependency chain: create -> photos -> submit -> intimation.
  A later stage never fires while an earlier stage is pending (this is what
  stops photo PUTs racing ahead of their create, and submits racing photos).
* Lost-response recovery everywhere: every request is idempotent server-side.
* 409 MISSING_PHOTOS on submit re-queues the missing photo ops and retries.
* 422 SHA256_MISMATCH is TRANSIENT (retry, max 3); every other 4xx parks with
  a user-visible error.
* Receipts: a report is only "synced" after the POST /submit receipt arrives,
  and photo blobs are kept (never dropped before a receipt).
* 410 Gone is terminal: drop the local draft, blobs and ops; surface a notice.
* Server idempotency is the real protection - this runner is best-effort
  scheduling guarded by Web Locks (in-memory fallback).
*/
import { db, type OutboxRow, type PhotoRow, type Receipt } from "../db";
import * as api from "./api";
import Dexie from "dexie";
import { getDeviceFix, shouldBackfill } from "./geo";

export type SyncPhase = "idle" | "running" | "error";
export interface SyncNotice {
  code: "report_deleted";
  reportId: string;
}
export interface SyncState {
  phase: SyncPhase;
  pending: number;
  notice?: SyncNotice;
}

type Listener = (state: SyncState) => void;
const listeners = new Set<Listener>();
let lastNotice: SyncNotice | undefined;

export function onSyncState(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

async function emit(phase: SyncPhase, notice?: SyncNotice): Promise<void> {
  if (notice) lastNotice = notice;
  const pending = await db.outbox.where("done").equals(0).count();
  const state: SyncState = { phase, pending };
  if (lastNotice) state.notice = lastNotice;
  for (const fn of listeners) fn(state);
}

export function clearNotice(): void {
  lastNotice = undefined;
}

/**
 * Exponential backoff with jitter (spec section 8). Pure and injectable so
 * Vitest can assert monotonic + bounded behaviour without timers.
 * attempts=1 -> ~2s, 2 -> ~4s ... capped at 60s, + up to 500ms jitter.
 */
export function backoffDelayMs(attempts: number, jitter01 = Math.random()): number {
  const base = Math.min(60_000, 2 ** attempts * 1_000);
  return base + Math.floor(jitter01 * 500);
}

// ------------------------- demo sync-log event bus (phase 6) -------------
/** Minimal structured events for the ?demo=1 live sync log. Emitted only
 *  when at least one listener exists - farmer builds without the toolbar
 *  pay nothing (one Set.size check per event site). */
export interface SyncEvent {
  ts: number;
  kind: "running" | "stage" | "status" | "backoff" | "parked" | "idle";
  reportId?: string;
  type?: OutboxRow["type"];
  attempts?: number;
  delayMs?: number;
  status?: number;
  note?: string;
}
type SyncEventListener = (e: SyncEvent) => void;
const eventListeners = new Set<SyncEventListener>();

export function onSyncEvent(fn: SyncEventListener): () => void {
  eventListeners.add(fn);
  return () => eventListeners.delete(fn);
}

/** Emit one event; no-op while nobody listens (demo log + tests). */
export function emitSyncEvent(e: Omit<SyncEvent, "ts">): void {
  if (eventListeners.size === 0) return;
  const ev: SyncEvent = { ts: Date.now(), ...e };
  for (const fn of eventListeners) fn(ev);
}

// --------------------- wake-up layer (phase 6, decision D27) -------------
/** Earlier code only flushed on user actions: a scheduled retry
 *  (nextAttemptAt) and a reconnect never woke the runner by themselves.
 *  Three triggers now do: `online` (IMMEDIATE - resets pending backoff,
 *  phase 6 fix 1), `visibilitychange -> visible` (respects backoff), and
 *  a single timer armed to the earliest pending nextAttemptAt. */
let wakeTimer: ReturnType<typeof setTimeout> | null = null;
let wakeupInstalled = false;

/** Earliest pending delay in ms, or null when nothing is waiting.
 *  Exported for tests; also drives the wake timer. */
export async function pendingWakeDelayMs(): Promise<number | null> {
  const pending = await db.outbox.where("done").equals(0).toArray();
  let min: number | null = null;
  for (const op of pending) {
    if (min === null || op.nextAttemptAt < min) min = op.nextAttemptAt;
  }
  return min === null ? null : Math.max(0, min - Date.now());
}

async function armWakeTimer(): Promise<void> {
  if (wakeTimer !== null) {
    clearTimeout(wakeTimer);
    wakeTimer = null;
  }
  const delay = await pendingWakeDelayMs();
  if (delay === null || delay > 2_147_483_647) return;
  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    if (!db.isOpen()) return;
    void runSync().catch((error: unknown) => {
      if (error instanceof Dexie.DatabaseClosedError) return;
      throw error;
    });
  }, delay + 20);
}

/** Install once from main.tsx (idempotent, safe under StrictMode). */
export function installSyncWakeup(): void {
  if (wakeupInstalled || typeof window === "undefined") return;
  wakeupInstalled = true;
  // Fix 1: reconnect flushes IMMEDIATELY - any pending backoff is reset so
  // offline-queued drafts do not stall behind nextAttemptAt. Normal 503
  // backoff stays intact for every other trigger (timer / visibility).
  window.addEventListener("online", () => {
    void runSync({ ignoreBackoff: true });
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void runSync();
  });
  // Boot flush: reopening the app sends anything still queued (also the
  // belt-and-braces path if a browser never fires `online` after a reload).
  void runSync();
}

/** In-memory fallback (no Web Locks, e.g. node tests): serialize runs via a
 *  tail promise. A wake-up that lands mid-run is NEVER dropped - it chains
 *  and executes right after the current run (Web Locks queues the same way
 *  in real browsers; `if (running) return` used to lose the online flush). */
let runTail: Promise<void> = Promise.resolve();

export interface RunSyncOptions {
  /** Reconnect path only (phase 6 fix 1): reset future nextAttemptAt
   *  gates so queued work flushes at once. */
  ignoreBackoff?: boolean;
}

export async function runSync(opts: RunSyncOptions = {}): Promise<void> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks?.request) {
    await locks.request("crop-evidence-sync", () => flush(opts));
    return;
  }
  const prev = runTail;
  let release!: () => void;
  runTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    await flush(opts);
  } finally {
    release();
  }
}

function dbClosed(err: unknown): boolean {
  const name = err instanceof Error ? err.name : "";
  return name === "DatabaseClosedError" || String(err).includes("DatabaseClosedError");
}

async function flush(opts: RunSyncOptions = {}): Promise<void> {
  try {
    await flushInner(opts);
  } catch (err) {
    // A test (or a page unload) can close IndexedDB while a flush is in
    // flight. That is not a sync failure to surface.
    if (!dbClosed(err)) throw err;
  }
}

async function flushInner(opts: RunSyncOptions = {}): Promise<void> {
  if (opts.ignoreBackoff) {
    // Reset pending backoff gates to "due now" (online event only).
    await db.outbox
      .where("done")
      .equals(0)
      .and((o) => o.nextAttemptAt > Date.now())
      .modify({ nextAttemptAt: Date.now() });
  }
  await emit("running");
  emitSyncEvent({ kind: "running" });
  const now = Date.now();
  const ops = await db.outbox
    .where("done")
    .equals(0)
    .and((o) => o.nextAttemptAt <= now)
    .sortBy("seq");

  // Group by report; readiness gates enforce the dependency chain even when
  // re-queued ops get fresh (higher) sequence numbers.
  const byReport = new Map<string, OutboxRow[]>();
  for (const op of ops) {
    const list = byReport.get(op.reportId) ?? [];
    list.push(op);
    byReport.set(op.reportId, list);
  }
  for (const [reportId, reportOps] of byReport) {
    // Multi-pass within a report: each pass RE-QUERIES due ops so that ops
    // created mid-flush (MISSING_PHOTOS recovery) join the run immediately.
    // Backoff gates (nextAttemptAt) are respected by the query itself.
    void reportOps;
    for (let pass = 0; pass < 6; pass++) {
      const due = await db.outbox
        .where("reportId")
        .equals(reportId)
        .and((o) => o.done === 0 && o.nextAttemptAt <= Date.now())
        .sortBy("seq");
      if (due.length === 0) break;
      let progress = false;
      for (const op of due) {
        if (!(await isReady(op))) continue; // waiting on an earlier stage
        await runOp(op);
        progress = true;
      }
      if (!progress) break; // nothing was ready
    }
  }
  await markFullySynced();
  await armWakeTimer(); // schedule the next retry wake (phase 6, D27)
  await emit("idle");
  emitSyncEvent({ kind: "idle" });
}

async function hasPending(reportId: string, types: OutboxRow["type"][]): Promise<boolean> {
  return (
    (await db.outbox
      .where("reportId")
      .equals(reportId)
      .and((o) => o.done === 0 && types.includes(o.type))
      .count()) > 0
  );
}

/** Strict chain: create -> photos -> submit -> intimation. */
async function isReady(op: OutboxRow): Promise<boolean> {
  const rid = op.reportId;
  switch (op.type) {
    case "create":
      return true;
    case "photo":
      return !(await hasPending(rid, ["create"]));
    case "submit":
      return !(await hasPending(rid, ["create", "photo"]));
    case "intimation":
      return !(await hasPending(rid, ["create", "photo", "submit"]));
  }
}

async function runOp(op: OutboxRow): Promise<void> {
  const draft = await db.drafts.get(op.reportId);
  if (!draft) {
    await db.outbox.update(op.seq!, { done: 1 });
    return;
  }
  emitSyncEvent({ kind: "stage", reportId: op.reportId, type: op.type });

  if (op.type === "create") {
    const res = await api.putReport(draft.id, draft.token, draft.payload);
    await handleResult(op, draft.id, res.status, res.body, res.networkError, res.retryAfterMs);
  } else if (op.type === "photo" && op.photoId) {
    let photo = await db.photos.get(op.photoId);
    if (!photo) {
      await db.outbox.update(op.seq!, { done: 1 });
      return;
    }
    photo = await attachLateDeviceFix(photo);
    const form = new FormData();
    form.append("file", photo.blob, "photo.jpg");
    form.append("kind", photo.kind);
    form.append("client_sha256", photo.clientSha256);
    form.append("capture_source", photo.captureSource);
    form.append("location_source", photo.locationSource ?? (photo.lat != null ? "exif" : "none"));
    if (photo.capturedAt) form.append("captured_at", photo.capturedAt);
    if (photo.gpsAccuracyM != null) form.append("gps_accuracy_m", String(photo.gpsAccuracyM));
    if (photo.lat != null) form.append("location_lat", String(photo.lat));
    if (photo.lon != null) form.append("location_lon", String(photo.lon));
    if (photo.locationFixAt) form.append("location_fix_at", photo.locationFixAt);

    const res = await api.putPhoto(draft.id, photo.id, draft.token, form);
    if (res.status === 200 || res.status === 201) {
      // A lossless strip makes server_sha256 differ from client_sha256.
      // That is success. SHA256_MISMATCH is only the 422 code below.
      const stored = (res.body ?? {}) as { server_sha256?: string };
      void stored.server_sha256;
      await db.photos.update(photo.id, { state: "synced" });
    }
    await handleResult(op, draft.id, res.status, res.body, res.networkError, res.retryAfterMs);
  } else if (op.type === "submit") {
    const photoIds = op.photoIds ?? [];
    const res = await api.putSubmit(draft.id, draft.token, photoIds);
    if (res.status === 200 && res.body) {
      // Persist the receipt BEFORE anything is called "synced".
      await db.drafts.update(draft.id, { receipt: res.body as Receipt });
    }
    await handleResult(op, draft.id, res.status, res.body, res.networkError, res.retryAfterMs);
  } else if (op.type === "intimation" && op.intimation) {
    const res = await api.patchIntimation(draft.id, draft.token, {
      intimated_at: op.intimation.intimatedAt,
      docket_number: op.intimation.docketNumber,
    });
    await handleResult(op, draft.id, res.status, res.body, res.networkError, res.retryAfterMs);
  }
}

interface ErrorBody {
  detail?: unknown;
  code?: string;
  missing_photo_ids?: string[];
}

/** If a device fix arrived after the photo was saved, attach it before upload.
 *  Never overwrites an EXIF point or a fix already chosen. */
async function attachLateDeviceFix(photo: PhotoRow): Promise<PhotoRow> {
  const fix = getDeviceFix();
  if (!fix || !shouldBackfill(photo)) return photo;
  const patch = {
    lat: fix.latitude,
    lon: fix.longitude,
    gpsAccuracyM: fix.accuracy_m ?? undefined,
    locationFixAt: fix.location_fix_at,
    locationSource: "device" as const,
  };
  await db.photos.update(photo.id, patch);
  return { ...photo, ...patch };
}

async function handleResult(
  op: OutboxRow,
  reportId: string,
  status: number,
  body: unknown,
  networkError: boolean,
  retryAfterMs: number | null = null,
): Promise<void> {
  const err = (body ?? {}) as ErrorBody;
  emitSyncEvent({
    kind: "status",
    reportId,
    type: op.type,
    status,
    attempts: op.attempts,
    note: networkError ? "network" : err.code,
  });

  if (status === 200 || status === 201) {
    await db.outbox.update(op.seq!, { done: 1, lastStatus: status, lastError: undefined });
    return;
  }

  if (status === 410) {
    // Terminal: report deleted server-side. Retrying would resurrect data.
    await dropLocal(reportId);
    await emit("idle", { code: "report_deleted", reportId });
    return;
  }

  // 409 MISSING_PHOTOS on submit: recovery, not an error (spec phase 2).
  if (status === 409 && err.code === "MISSING_PHOTOS" && op.type === "submit") {
    await recoverMissingPhotos(op, reportId, err.missing_photo_ids ?? []);
    return;
  }

  // 422 SHA256_MISMATCH is transient (bytes corrupted in transit) - retry
  // with backoff, up to 3 attempts total, then park.
  if (status === 422 && err.code === "SHA256_MISMATCH") {
    if (op.attempts < 2) {
      await scheduleRetry(op, status, "sha256_mismatch");
    } else {
      await park(op, reportId, status, "sha256_mismatch");
    }
    return;
  }

  if (networkError || status === 0 || status === 429 || status >= 500) {
    await scheduleRetry(op, status, "network", status === 429 ? retryAfterMs : null);
    return;
  }

  // Everything else (400/403/409/422) is permanent without human action.
  await park(op, reportId, status, err.code ?? "rejected");
}

async function recoverMissingPhotos(
  submitOp: OutboxRow,
  reportId: string,
  missingIds: string[],
): Promise<void> {
  let recoverable = true;
  for (const pid of missingIds) {
    const photo = await db.photos.get(pid);
    const existingOp = await db.outbox
      .where("reportId")
      .equals(reportId)
      .and((o) => o.type === "photo" && o.photoId === pid)
      .first();
    if (photo && photo.blob && existingOp) {
      // Re-mark pending; the submit readiness gate waits for it.
      await db.outbox.update(existingOp.seq!, {
        done: 0,
        attempts: 0,
        nextAttemptAt: Date.now(),
        lastError: undefined,
      });
    } else if (photo && photo.blob) {
      await db.outbox.add({
        reportId,
        type: "photo",
        photoId: pid,
        attempts: 0,
        nextAttemptAt: Date.now(),
        done: 0,
      });
    } else {
      recoverable = false; // blob lost - needs a human
    }
  }
  if (recoverable) {
    // Keep the submit op pending; it retries after the photo ops complete.
    await db.outbox.update(submitOp.seq!, {
      attempts: submitOp.attempts + 1,
      lastStatus: 409,
      lastError: "missing_photos",
      nextAttemptAt: Date.now(),
    });
  } else {
    await park(submitOp, reportId, 409, "missing_local_blob");
  }
}

async function park(op: OutboxRow, reportId: string, status: number, code: string): Promise<void> {
  await db.outbox.update(op.seq!, {
    attempts: op.attempts + 1,
    lastStatus: status,
    lastError: code,
    nextAttemptAt: Number.MAX_SAFE_INTEGER, // parked; user must act
  });
  await db.drafts.update(reportId, { state: "error" });
  emitSyncEvent({
    kind: "parked",
    reportId,
    type: op.type,
    status,
    attempts: op.attempts + 1,
    note: code,
  });
}

async function scheduleRetry(
  op: OutboxRow,
  status: number,
  code: string,
  retryAfterMs: number | null = null,
): Promise<void> {
  const attempts = op.attempts + 1;
  const backoff = backoffDelayMs(attempts);
  const delayMs =
    retryAfterMs != null && Number.isFinite(retryAfterMs)
      ? Math.max(backoff, retryAfterMs)
      : backoff;
  await db.outbox.update(op.seq!, {
    attempts,
    lastStatus: status,
    lastError: code,
    nextAttemptAt: Date.now() + delayMs,
  });
  emitSyncEvent({
    kind: "backoff",
    reportId: op.reportId,
    type: op.type,
    attempts,
    delayMs,
    status,
    note: code,
  });
}

async function dropLocal(reportId: string): Promise<void> {
  const photos = await db.photos.where("reportId").equals(reportId).toArray();
  for (const p of photos) await db.photos.delete(p.id);
  await db.outbox.where("reportId").equals(reportId).delete(); // spec: delete the ops
  await db.drafts.delete(reportId);
}

/**
 * "Synced" only when the submit receipt exists AND nothing is left to send.
 * (Spec: never mark a report synced before the POST /submit receipt.)
 */
async function markFullySynced(): Promise<void> {
  const queued = await db.drafts.where("state").equals("queued").toArray();
  for (const d of queued) {
    const pending = await db.outbox
      .where("reportId")
      .equals(d.id)
      .and((o) => o.done === 0)
      .count();
    if (pending === 0 && d.receipt) await db.drafts.update(d.id, { state: "synced" });
  }
}

/**
 * Queue an official-intimation record (D1: allowed after freeze; syncs after
 * submit per the outbox order). Works fully offline.
 */
export async function queueIntimation(
  reportId: string,
  intimatedAt: string,
  docketNumber: string,
): Promise<void> {
  const value = { intimatedAt, docketNumber };
  await db.drafts.update(reportId, { intimation: value });
  await db.outbox.add({
    reportId,
    type: "intimation",
    intimation: value,
    attempts: 0,
    nextAttemptAt: Date.now(),
    done: 0,
  });
  void runSync();
}
