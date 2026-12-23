/** Phase 6: api.ts demo faults + in-memory Duplicate Resend slot. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearLastRequest,
  getLastRequest,
  putPhoto,
  putReport,
  putSubmit,
  resendLastRequest,
} from "./api";
import { setDemoFaultHook } from "./demoHooks";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  clearLastRequest();
  setDemoFaultHook(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDemoFaultHook(null);
  clearLastRequest();
});

describe("lastRequest recording (in-memory only, fix 4)", () => {
  it("records PUT /reports/{id} and POST .../submit, never photo PUTs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ status: "created" }, 201)),
    );

    await putReport("r1", "tok", { farmer_name: "X" });
    let last = getLastRequest();
    expect(last).not.toBeNull();
    expect(last!.method).toBe("PUT");
    expect(last!.url).toContain("/api/v1/reports/r1");
    expect(last!.responseBody).toBe(JSON.stringify({ status: "created" }));

    // photo PUT is NOT a resend target - slot must stay on the report PUT
    await putPhoto("r1", "p1", "tok", new FormData());
    last = getLastRequest();
    expect(last!.url).not.toContain("/photos/");

    await putSubmit("r1", "tok", ["p1"]);
    last = getLastRequest();
    expect(last!.method).toBe("POST");
    expect(last!.url).toContain("/submit");
  });

  it("resend returns the byte-identical response body; clear empties the slot", async () => {
    const body = { report_id: "r1", submitted_at: "2026-12-10T12:00:00Z" };
    vi.stubGlobal("fetch", vi.fn(async () => json(body, 200)));

    expect(await resendLastRequest()).toBeNull(); // nothing recorded yet
    await putSubmit("r1", "tok", ["p1"]);
    const result = await resendLastRequest();
    expect(result).not.toBeNull();
    expect(result!.status).toBe(200);
    expect(result!.identical).toBe(true);
    expect(result!.bodyText).toBe(JSON.stringify(body));

    clearLastRequest();
    expect(getLastRequest()).toBeNull();
    expect(await resendLastRequest()).toBeNull();
  });
});

describe("demo fault short-circuits (no hook = zero cost)", () => {
  it("offline hook: returns networkError without calling fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    setDemoFaultHook(() => ({ kind: "offline" }));

    const res = await putReport("r1", "tok", {});
    expect(res).toEqual({ status: 0, body: null, networkError: true, retryAfterMs: null });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getLastRequest()).toBeNull(); // failed attempts never record
  });

  it("503 hook: synthetic 503 without calling fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    setDemoFaultHook(() => ({ kind: "status503" }));

    const res = await putSubmit("r1", "tok", []);
    expect(res.status).toBe(503);
    expect(res.networkError).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
