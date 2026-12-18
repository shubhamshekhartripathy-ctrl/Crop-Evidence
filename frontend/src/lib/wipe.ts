/** "Clear local copy from this phone" — LOCAL ONLY (D1 alignment).
 *
 * There is no farmer-facing server DELETE endpoint (never was, D1): this
 * wipe removes the device's own IndexedDB rows, localStorage and non-app-shell
 * Cache Storage entries. Reports already received by the server are untouched.
 *
 * Workbox precache buckets are matched by PREFIX ("workbox-precache") because
 * Workbox appends revision hashes to cache names — an exact-name match would
 * silently break the offline app shell after the first update.
 */
import { db } from "../db";
import { clearLastRequest } from "./api";

export interface UnsyncedSummary {
  /** Drafts with no server receipt — wiping them loses them forever. */
  unsyncedDrafts: number;
  /** Outbox ops still queued (create/photo/submit/intimation). */
  pendingOps: number;
  total: number;
}

export interface WipeResult {
  drafts: number;
  photos: number;
  outbox: number;
  meta: number;
  /** Non-app-shell caches deleted. */
  localCaches: number;
  /** Workbox precache buckets kept (offline app shell). */
  keptCaches: number;
}

/** Counts what would be permanently lost if the user confirms the wipe. */
export async function detectUnsynced(): Promise<UnsyncedSummary> {
  const drafts = await db.drafts.toArray();
  const unsyncedDrafts = drafts.filter((d) => !d.receipt).length;
  const pendingOps = await db.outbox.where("done").equals(0).count();
  return { unsyncedDrafts, pendingOps, total: unsyncedDrafts + pendingOps };
}

/** Wipes local data only. Returns counts for the honest success message. */
export async function wipeLocalData(): Promise<WipeResult> {
  const result: WipeResult = {
    drafts: await db.drafts.count(),
    photos: await db.photos.count(),
    outbox: await db.outbox.count(),
    meta: await db.meta.count(),
    localCaches: 0,
    keptCaches: 0,
  };

  await Promise.all([
    db.drafts.clear(),
    db.photos.clear(),
    db.outbox.clear(),
    db.meta.clear(),
  ]);
  clearLastRequest(); // demo Duplicate Resend slot - in-memory only, never persisted

  if (typeof localStorage !== "undefined") {
    localStorage.clear();
  }

  if (typeof caches !== "undefined") {
    for (const name of await caches.keys()) {
      if (name.startsWith("workbox-precache")) {
        result.keptCaches += 1; // app shell — never delete
        continue;
      }
      await caches.delete(name);
      result.localCaches += 1;
    }
  }

  return result;
}
