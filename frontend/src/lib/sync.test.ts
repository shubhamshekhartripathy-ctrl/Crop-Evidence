/**
 * Phase 2 sync test matrix (spec: Vitest + fake-indexeddb).
 * IMPORTANT: fake only the Date (vi.useFakeTimers({toFake: ["Date"]})) -
 * faking setTimeout/setInterval makes fake-indexeddb hang.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type OutboxRow, type PhotoKind } from "../db";
import {
  backoffDelayMs,
  installSyncWakeup,
  onSyncEvent,
  pendingWakeDelayMs,
  queueIntimation,
  runSync,
  type SyncEvent,
} from "./sync";

// ---------- stub fetch ----------

type Responder = (url: string, init?: RequestInit) => Response | "NETWORK_ERROR";

interface Route {
  match: (url: string, init?: RequestInit) => boolean;
  respond: Responder;
}

function stubFetch(routes: Route[]): { calls: string[] } {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      for (const r of routes) {
        if (r.match(url, init)) {
          const out = r.respond(url, init);
          if (out === "NETWORK_ERROR") throw new TypeError("network down");
          return out;
        }
      }
      return new Response(JSON.stringify({ detail: "no route" }), { status: 404 });
    }),
  );
  return { calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const RECEIPT = (rid: string, photoCount = 2) => ({
  report_id: rid,
  submitted_at: "2026-12-10T12:00:00Z",
  received_at: "2026-12-10T12:00:00Z",
  photo_count: photoCount,
  window_72h_status: "REPORTED_IN_TIME",
});

const isSubmit = (u: string) => u.includes("/submit");
const isPhoto = (u: string) => u.includes("/photos/");
const isIntimation = (u: string) => u.includes("/intimation");
const photoIdIn = (u: string) => u.split("/photos/")[1];

// ---------- seeding ----------

async function seedDraft(id = "r1"): Promise<void> {
  const now = new Date().toISOString();
  await db.drafts.put({
    id,
    eventId: "evt-1",
    payload: { farmer_name: "Test" },
    token: "tok",
    frozen: true,
    state: "queued",
    createdAt: now,
    updatedAt: now,
  });
}

async function seedPhoto(id: string, reportId = "r1", kind: PhotoKind = "WIDE"): Promise<void> {
  await db.photos.put({
    id,
    reportId,
    kind,
    blob: new Blob(["photo-bytes"]),
    clientSha256: "a".repeat(64),
    captureSource: "CAMERA_BUTTON",
    state: "pending",
  });
}

async function enqueue(specs: Array<Partial<OutboxRow> & { type: OutboxRow["type"] }>): Promise<void> {
  for (const s of specs) {
    await db.outbox.add({
      reportId: "r1",
      attempts: 0,
      nextAttemptAt: 0,
      done: 0,
      ...s,
    } as OutboxRow);
  }
}

// ---------- lifecycle ----------

beforeEach(async () => {
  db.close();
  await db.delete();
  await db.open();
  vi.useFakeTimers({ toFake: ["Date"] }); // Date only - see file header
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ---------- tests ----------

describe("sync chain", () => {
  it("1. happy path: strict order create -> photo1 -> photo2 -> submit, receipt saved", async () => {
    await seedDraft();
    await seedPhoto("p1", "r1", "WIDE");
    await seedPhoto("p2", "r1", "CLOSEUP");
    await enqueue([
      { type: "create" },
      { type: "photo", photoId: "p1" },
      { type: "photo", photoId: "p2" },
      { type: "submit", photoIds: ["p1", "p2"] },
    ]);

    const { calls } = stubFetch([
      { match: isSubmit, respond: () => json(RECEIPT("r1", 2), 200) },
      { match: isPhoto, respond: () => json({ status: "created" }, 201) },
      { match: (u) => u.includes("/reports/"), respond: () => json({ status: "created" }, 201) },
    ]);

    await runSync();

    expect(calls).toHaveLength(4);
    expect(calls[0].startsWith("PUT ")).toBe(true); // create
    expect(isPhoto(calls[1])).toBe(true);
    expect(isPhoto(calls[2])).toBe(true);
    expect(isSubmit(calls[3])).toBe(true);

    const draft = await db.drafts.get("r1");
    expect(draft?.receipt).toEqual(RECEIPT("r1", 2));
    expect(draft?.state).toBe("synced");
    expect(await db.outbox.where("done").equals(0).count()).toBe(0);
  });

  it("2. per-photo resume: photo2 fails -> next flush resumes at photo2 then submit", async () => {
    await seedDraft();
    await seedPhoto("p1", "r1", "WIDE");
    await seedPhoto("p2", "r1", "CLOSEUP");
    await enqueue([
      { type: "create" },
      { type: "photo", photoId: "p1" },
      { type: "photo", photoId: "p2" },
      { type: "submit", photoIds: ["p1", "p2"] },
    ]);

    let p2Broken = true;
    const { calls } = stubFetch([
      { match: isSubmit, respond: () => json(RECEIPT("r1", 2), 200) },
      {
        match: (u) => isPhoto(u) && photoIdIn(u) === "p2",
        respond: () => (p2Broken ? "NETWORK_ERROR" : json({ status: "created" }, 201)),
      },
      { match: isPhoto, respond: () => json({ status: "created" }, 201) },
      { match: (u) => u.includes("/reports/"), respond: () => json({ status: "created" }, 201) },
    ]);

    await runSync();
    // create ok, photo1 ok, photo2 network error -> submit must NOT fire.
    expect(calls.some(isSubmit)).toBe(false);
    expect(await db.drafts.get("r1").then((d) => d?.state)).toBe("queued"); // never "synced" early

    // Second flush after backoff: skips create + photo1, resumes at photo2.
    p2Broken = false;
    calls.length = 0;
    vi.setSystemTime(new Date("2026-12-10T12:05:00Z")); // past backoff
    await runSync();

    // Exactly photo2 PUT + submit POST - create/photo1 are done and skipped.
    expect(calls).toHaveLength(2);
    expect(isPhoto(calls[0])).toBe(true);
    expect(calls.some(isSubmit)).toBe(true);
    const draft = await db.drafts.get("r1");
    expect(draft?.receipt).toEqual(RECEIPT("r1", 2));
    expect(draft?.state).toBe("synced");
  });

  it("3. create failure (503) blocks photo and submit", async () => {
    await seedDraft();
    await seedPhoto("p1", "r1", "WIDE");
    await enqueue([
      { type: "create" },
      { type: "photo", photoId: "p1" },
      { type: "submit", photoIds: ["p1"] },
    ]);

    const { calls } = stubFetch([
      { match: isPhoto, respond: () => json({ status: "created" }, 201) },
      { match: isSubmit, respond: () => json(RECEIPT("r1", 1), 200) },
      { match: (u) => u.includes("/reports/"), respond: () => json({ detail: "down" }, 503) },
    ]);

    await runSync();
    expect(calls).toHaveLength(1); // only the create attempt
    expect(calls.some(isPhoto)).toBe(false);
    expect(calls.some(isSubmit)).toBe(false);
  });

  it("4a. 422 SHA256_MISMATCH retries (max 3) and then succeeds", async () => {
    await seedDraft();
    await seedPhoto("p1", "r1", "WIDE");
    await enqueue([{ type: "create" }, { type: "photo", photoId: "p1" }, { type: "submit", photoIds: ["p1"] }]);

    let photoCalls = 0;
    stubFetch([
      { match: isSubmit, respond: () => json(RECEIPT("r1", 1), 200) },
      {
        match: isPhoto,
        respond: () => {
          photoCalls += 1;
          return photoCalls <= 2
            ? json({ detail: "SHA-256 mismatch; retry upload", code: "SHA256_MISMATCH" }, 422)
            : json({ status: "created" }, 201);
        },
      },
      { match: (u) => u.includes("/reports/"), respond: () => json({ status: "created" }, 201) },
    ]);

    await runSync(); // attempt 1 fails
    vi.setSystemTime(new Date("2026-12-10T12:05:00Z"));
    await runSync(); // attempt 2 fails
    vi.setSystemTime(new Date("2026-12-10T12:15:00Z"));
    await runSync(); // attempt 3 succeeds -> submit

    expect(photoCalls).toBe(3);
    const draft = await db.drafts.get("r1");
    expect(draft?.state).toBe("synced");
  });

  it("4b. 422 validation error parks after one call (not retried)", async () => {
    await seedDraft();
    await seedPhoto("p1", "r1", "WIDE");
    await enqueue([{ type: "create" }, { type: "photo", photoId: "p1" }, { type: "submit", photoIds: ["p1"] }]);

    let photoCalls = 0;
    const { calls } = stubFetch([
      { match: isSubmit, respond: () => json(RECEIPT("r1", 1), 200) },
      {
        match: isPhoto,
        respond: () => {
          photoCalls += 1;
          return json({ detail: "bad request", code: "VALIDATION" }, 422);
        },
      },
      { match: (u) => u.includes("/reports/"), respond: () => json({ status: "created" }, 201) },
    ]);

    await runSync();
    vi.setSystemTime(new Date("2026-12-11T12:00:00Z"));
    await runSync();

    expect(photoCalls).toBe(1); // parked, no retry
    expect(calls.some(isSubmit)).toBe(false);
    expect(await db.drafts.get("r1").then((d) => d?.state)).toBe("error");
  });

  it("5. 409 MISSING_PHOTOS recovery: re-queues missing photo and resubmits", async () => {
    await seedDraft();
    await seedPhoto("p1", "r1", "WIDE");
    await seedPhoto("p2", "r1", "CLOSEUP");
    // p2's photo op was lost before the first flush (the scenario the spec names).
    await enqueue([
      { type: "create" },
      { type: "photo", photoId: "p1" },
      { type: "submit", photoIds: ["p1", "p2"] },
    ]);

    let submits = 0;
    stubFetch([
      {
        match: isSubmit,
        respond: () => {
          submits += 1;
          return submits === 1
            ? json({ detail: "missing photos", code: "MISSING_PHOTOS", missing_photo_ids: ["p2"] }, 409)
            : json(RECEIPT("r1", 2), 200);
        },
      },
      { match: isPhoto, respond: () => json({ status: "created" }, 201) },
      { match: (u) => u.includes("/reports/"), respond: () => json({ status: "created" }, 201) },
    ]);

    await runSync(); // submit 409 -> recovery re-queues p2; multi-pass sends p2 + resubmits
    expect(submits).toBe(2);
    const draft = await db.drafts.get("r1");
    expect(draft?.receipt).toEqual(RECEIPT("r1", 2));
    expect(draft?.state).toBe("synced");
  });

  it("6. 410 Gone: drops draft, photo blobs and outbox ops; never resurrects", async () => {
    await seedDraft();
    await seedPhoto("p1", "r1", "WIDE");
    await seedPhoto("p2", "r1", "CLOSEUP");
    await enqueue([
      { type: "create" },
      { type: "photo", photoId: "p1" },
      { type: "photo", photoId: "p2" },
      { type: "submit", photoIds: ["p1", "p2"] },
    ]);

    const { calls } = stubFetch([
      { match: isPhoto, respond: () => json({ status: "created" }, 201) },
      { match: isSubmit, respond: () => json(RECEIPT("r1", 2), 200) },
      { match: (u) => u.includes("/reports/"), respond: () => json({ detail: "gone" }, 410) },
    ]);

    await runSync();

    expect(await db.drafts.get("r1")).toBeUndefined();
    expect(await db.photos.count()).toBe(0); // blobs gone
    expect(await db.outbox.count()).toBe(0); // ops gone
    expect(calls.some(isPhoto)).toBe(false); // nothing ran after the 410

    // Next flush: nothing left to resurrect.
    calls.length = 0;
    await runSync();
    expect(calls).toHaveLength(0);
  });

  it("7. concurrent flush guard: no double-sent requests", async () => {
    await seedDraft();
    await seedPhoto("p1", "r1", "WIDE");
    await enqueue([{ type: "create" }, { type: "photo", photoId: "p1" }, { type: "submit", photoIds: ["p1"] }]);

    const { calls } = stubFetch([
      {
        match: isSubmit,
        respond: () => json(RECEIPT("r1", 1), 200),
      },
      {
        match: isPhoto,
        respond: () => json({ status: "created" }, 201),
      },
      {
        match: (u) => u.includes("/reports/"),
        respond: () => json({ status: "created" }, 201),
      },
    ]);

    // Two overlapping flushes (manual + online event). Web Locks is absent in
    // node; the in-memory fallback must collapse them.
    await Promise.all([runSync(), runSync(), runSync()]);

    expect(calls.filter((c) => c.includes("/reports/r1"))).toHaveLength(3); // one each
  });

  it("8. backoffDelayMs is monotonic and bounded (60s + jitter)", () => {
    const flat = (n: number) => backoffDelayMs(n, 0);
    expect(flat(1)).toBe(2_000);
    expect(flat(2)).toBe(4_000);
    expect(flat(5)).toBe(32_000);
    expect(flat(6)).toBe(60_000); // capped
    for (let n = 1; n < 20; n++) {
      expect(flat(n + 1)).toBeGreaterThanOrEqual(flat(n));
    }
    expect(backoffDelayMs(50, 1)).toBeLessThanOrEqual(60_500); // bounded + jitter
    expect(backoffDelayMs(50, 0.5)).toBeGreaterThanOrEqual(60_000);
  });

  it("9. intimation waits for submit; then PATCHes once (receipt still intact)", async () => {
    await seedDraft();
    await seedPhoto("p1", "r1", "WIDE");
    await enqueue([
      { type: "create" },
      { type: "photo", photoId: "p1" },
      { type: "submit", photoIds: ["p1"] },
      {
        type: "intimation",
        intimation: { intimatedAt: "2026-12-03T10:00:00Z", docketNumber: "DKT-1" },
      },
    ]);

    const { calls } = stubFetch([
      { match: isIntimation, respond: () => json({ ok: true }, 200) },
      { match: isSubmit, respond: () => json(RECEIPT("r1", 1), 200) },
      { match: isPhoto, respond: () => json({ status: "created" }, 201) },
      { match: (u) => u.includes("/reports/"), respond: () => json({ status: "created" }, 201) },
    ]);

    await runSync();

    expect(calls.map((c) => c.split(" ")[1]?.split("/api/v1")[1])).toEqual([
      "/reports/r1",
      "/reports/r1/photos/p1",
      "/reports/r1/submit",
      "/reports/r1/intimation",
    ]);
    const draft = await db.drafts.get("r1");
    expect(draft?.receipt).toEqual(RECEIPT("r1", 1)); // receipt never lost
    expect(draft?.state).toBe("synced");
    expect(await db.outbox.where("done").equals(0).count()).toBe(0);
  });
});


// ---------- phase 6: wake-up layer (D27) + demo event bus ----------

describe("phase 6 wake-up (D27)", () => {
  it("runSync({ignoreBackoff:true}) flushes an op waiting on backoff", async () => {
    await seedDraft();
    await enqueue([
      { type: "create", nextAttemptAt: Date.now() + 60_000, attempts: 1 },
    ]);
    stubFetch([
      { match: (u) => u.includes("/reports/"), respond: () => json({ status: "created" }, 201) },
    ]);

    await runSync(); // not due -> untouched
    let [op] = await db.outbox.toArray();
    expect(op.done).toBe(0);

    await runSync({ ignoreBackoff: true }); // reconnect semantics
    [op] = await db.outbox.toArray();
    expect(op.done).toBe(1);
  });

  it("the `online` event resets backoff and flushes immediately", async () => {
    // node test env: minimal window/document EventTargets for the wake layer
    const win = new EventTarget();
    const doc = new EventTarget();
    Object.defineProperty(doc, "visibilityState", { value: "visible", configurable: true });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    installSyncWakeup(); // idempotent (main.tsx also calls it)
    await seedDraft();
    await enqueue([
      { type: "create", nextAttemptAt: Date.now() + 60_000, attempts: 3 },
    ]);
    stubFetch([
      { match: (u) => u.includes("/reports/"), respond: () => json({ status: "created" }, 201) },
    ]);

    win.dispatchEvent(new Event("online"));
    await vi.waitFor(async () => {
      const [op] = await db.outbox.toArray();
      expect(op.done).toBe(1);
    });
  });

  it("pendingWakeDelayMs reports the earliest wait (or null when idle)", async () => {
    expect(await pendingWakeDelayMs()).toBeNull();
    await seedDraft();
    await enqueue([{ type: "create", nextAttemptAt: Date.now() + 30_000 }]);
    const delay = await pendingWakeDelayMs();
    expect(delay).not.toBeNull();
    expect(delay!).toBeGreaterThan(25_000);
    expect(delay!).toBeLessThanOrEqual(30_000);
    await db.outbox.where("done").equals(0).modify({ nextAttemptAt: Date.now() - 1000 });
    expect(await pendingWakeDelayMs()).toBe(0);
  });

  it("emits running/stage/status/idle events to subscribers only while listened", async () => {
    await seedDraft();
    await enqueue([{ type: "create" }]);
    stubFetch([
      { match: (u) => u.includes("/reports/"), respond: () => json({ status: "created" }, 201) },
    ]);

    const events: SyncEvent[] = [];
    const off = onSyncEvent((e) => events.push(e));
    await runSync();
    off();

    const kinds = events.map((e) => e.kind);
    expect(kinds).toContain("running");
    expect(kinds).toContain("stage");
    expect(kinds).toContain("status");
    expect(kinds).toContain("idle");
    const status = events.find((e) => e.kind === "status");
    expect(status?.status).toBe(201);
    expect(status?.type).toBe("create");
  });
});

describe("stage 4 outbox", () => {
  it("429 honours Retry-After and never parks the report", async () => {
    await seedDraft();
    await enqueue([{ type: "create" }]);
    stubFetch([
      {
        match: () => true,
        respond: () =>
          new Response(JSON.stringify({ detail: "slow" }), {
            status: 429,
            headers: { "Retry-After": "30" },
          }),
      },
    ]);
    await runSync();
    const op = await db.outbox.toCollection().first();
    expect(op?.done).toBe(0);
    expect(op?.lastError).toBe("network");
    expect(op?.nextAttemptAt).toBeGreaterThanOrEqual(Date.now() + 30_000);
    expect(await db.drafts.get("r1")).toBeTruthy();
  });

  it("a stripped photo (server sha differs) is success, not SHA256_MISMATCH", async () => {
    await seedDraft();
    await seedPhoto("p1");
    await enqueue([
      { type: "create" },
      { type: "photo", photoId: "p1" },
    ]);
    stubFetch([
      {
        match: isPhoto,
        respond: () => json({ status: "created", server_sha256: "b".repeat(64) }, 201),
      },
      { match: () => true, respond: () => json({ status: "created" }, 201) },
    ]);
    await runSync();
    expect((await db.photos.get("p1"))?.state).toBe("synced");
    const ops = await db.outbox.toArray();
    expect(ops.every((o) => o.done === 1)).toBe(true);
    expect(ops.some((o) => o.lastError === "sha256_mismatch")).toBe(false);
  });

  it("offline report plus PMFBY docket syncs PUT, photo, submit, then PATCH", async () => {
    await seedDraft();
    await seedPhoto("p1");
    await enqueue([
      { type: "create" },
      { type: "photo", photoId: "p1" },
      { type: "submit", photoIds: ["p1"] },
    ]);
    const { calls } = stubFetch([
      { match: isSubmit, respond: () => json(RECEIPT("r1", 1), 200) },
      { match: isPhoto, respond: () => json({ status: "created", server_sha256: "b".repeat(64) }, 201) },
      { match: isIntimation, respond: () => json({ status: "ok" }, 200) },
      { match: () => true, respond: () => json({ status: "created" }, 201) },
    ]);
    // Same call EvidencePacket's intimation form makes after an offline save.
    await queueIntimation("r1", "2026-12-10T11:00:00.000Z", "PMFBY-14447");
    await runSync();
    const interesting = calls.filter((c) => !c.includes("/events"));
    expect(interesting[0]).toMatch(/^PUT /);
    expect(interesting[0]).not.toContain("/photos/");
    expect(interesting[1]).toContain("/photos/");
    expect(interesting[2]).toContain("/submit");
    expect(interesting[3]).toContain("/intimation");
    expect(interesting[3]).toMatch(/^PATCH /);
    expect(await db.outbox.where("done").equals(0).count()).toBe(0);
  });
});
