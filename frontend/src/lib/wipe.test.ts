import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, type Receipt } from "../db";
import { detectUnsynced, wipeLocalData } from "./wipe";
import { getLastRequest, putReport } from "./api";

/** localStorage / caches are not present in the node test environment —
 *  polyfilled here so wipe.ts runs against observable fakes. */
function installFakes() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  });

  const caches = new Map<string, Set<string>>();
  vi.stubGlobal("caches", {
    keys: async () => [...caches.keys()],
    delete: async (k: string) => caches.delete(k),
    open: async (k: string) => {
      if (!caches.has(k)) caches.set(k, new Set());
      return { keys: async () => [...(caches.get(k) as Set<string>).keys()] };
    },
  });
  return { store, caches };
}

let fakes: ReturnType<typeof installFakes>;

beforeEach(async () => {
  fakes = installFakes();
  await Promise.all([
    db.drafts.clear(),
    db.photos.clear(),
    db.outbox.clear(),
    db.meta.clear(),
  ]);
});

function draft(id: string, receipt?: Receipt) {
  return {
    id,
    eventId: "e",
    payload: {},
    token: "t".repeat(64),
    frozen: true,
    state: "queued" as const,
    createdAt: "2026-12-16T00:00:00Z",
    updatedAt: "2026-12-16T00:00:00Z",
    ...(receipt ? { receipt } : {}),
  };
}

describe("detectUnsynced", () => {
  it("is zero on an empty device", async () => {
    expect(await detectUnsynced()).toEqual({ unsyncedDrafts: 0, pendingOps: 0, total: 0 });
  });

  it("counts drafts without a receipt and pending outbox ops", async () => {
    await db.drafts.put(draft("a")); // never reached server
    await db.drafts.put(draft("b", {
      report_id: "server-id",
      submitted_at: "2026-12-16T00:00:00Z",
      received_at: "2026-12-16T00:00:01Z",
      photo_count: 0,
      window_72h_status: "REPORTED_IN_TIME",
    })); // synced — not counted
    await db.outbox.add({
      reportId: "a",
      type: "submit",
      photoIds: [],
      attempts: 0,
      nextAttemptAt: 0,
      done: 0,
    });
    await db.outbox.add({
      reportId: "a",
      type: "create",
      attempts: 0,
      nextAttemptAt: 0,
      done: 1, // finished — not counted
    });

    const s = await detectUnsynced();
    expect(s.unsyncedDrafts).toBe(1);
    expect(s.pendingOps).toBe(1);
    expect(s.total).toBe(2);
  });
});

describe("wipeLocalData", () => {
  it("clears all four Dexie tables and localStorage", async () => {
    await db.drafts.put(draft("a"));
    await db.photos.put({
      id: "p1",
      reportId: "a",
      kind: "WIDE",
      blob: new Blob(["x"]),
      clientSha256: "00",
      captureSource: "CAMERA_BUTTON",
      state: "pending",
    });
    await db.outbox.add({
      reportId: "a",
      type: "create",
      attempts: 0,
      nextAttemptAt: 0,
      done: 0,
    });
    await db.meta.put({ key: "last-sync", value: 1 });
    fakes.store.set("crop-evidence-locale", "or");
    fakes.store.set("other-key", "v");

    const result = await wipeLocalData();

    expect(result).toMatchObject({ drafts: 1, photos: 1, outbox: 1, meta: 1 });
    expect(await db.drafts.count()).toBe(0);
    expect(await db.photos.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.meta.count()).toBe(0);
    expect(fakes.store.size).toBe(0); // localStorage cleared
  });

  it("keeps Workbox precache buckets (prefix match) and deletes other caches", async () => {
    fakes.caches.set("workbox-precache-v2-abc123", new Set(["index.html"]));
    fakes.caches.set("workbox-precache-v2-def456", new Set(["app.js"]));
    fakes.caches.set("runtime-image-cache", new Set(["photo.jpg"]));

    const result = await wipeLocalData();

    expect(result.keptCaches).toBe(2);
    expect(result.localCaches).toBe(1);
    const remaining = [...fakes.caches.keys()]; // fakes.caches is the backing Map
    expect(remaining).toEqual([
      "workbox-precache-v2-abc123",
      "workbox-precache-v2-def456",
    ]);
    expect(remaining.every((k) => k.startsWith("workbox-precache"))).toBe(true);
  });
});


describe("phase 6 lastRequest hygiene (fix 4)", () => {
  it("wipeLocalData clears the in-memory Duplicate Resend slot", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 201 })),
    );
    await putReport("r-demo", "tok", { farmer_name: "X" });
    expect(getLastRequest()).not.toBeNull();

    await wipeLocalData();
    expect(getLastRequest()).toBeNull();
  });
});
