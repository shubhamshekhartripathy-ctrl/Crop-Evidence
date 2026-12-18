// @vitest-environment jsdom
/** Phase 6: ?demo=1 toolbar - fault toggles, live sync log, health pill. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import DemoToolbar from "./DemoToolbar";
import { fireDemoFault, hasDemoFaultHook } from "../../lib/demoHooks";
import { emitSyncEvent } from "../../lib/sync";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("DemoToolbar", () => {
  it("registers the fault hook only while a toggle is on", () => {
    render(<DemoToolbar />);
    expect(hasDemoFaultHook()).toBe(false);

    fireEvent.click(screen.getByTestId("demo-toggle"));
    fireEvent.click(screen.getByTestId("demo-offline"));
    expect(hasDemoFaultHook()).toBe(true);
    expect(fireDemoFault({ url: "/api/v1/reports/r1", method: "PUT" })).toEqual({
      kind: "offline",
    });

    fireEvent.click(screen.getByTestId("demo-offline"));
    expect(hasDemoFaultHook()).toBe(false);
    expect(fireDemoFault({ url: "/u", method: "PUT" })).toBeNull();
  });

  it("503 toggle answers status503 for sync requests", () => {
    render(<DemoToolbar />);
    fireEvent.click(screen.getByTestId("demo-toggle"));
    fireEvent.click(screen.getByTestId("demo-503"));
    expect(fireDemoFault({ url: "/api/v1/reports/r1/submit", method: "POST" })).toEqual({
      kind: "status503",
    });
    // both off -> pass-through
    fireEvent.click(screen.getByTestId("demo-503"));
    expect(hasDemoFaultHook()).toBe(false);
  });

  it("renders live sync-log entries emitted on the event bus", () => {
    render(<DemoToolbar />);
    fireEvent.click(screen.getByTestId("demo-toggle"));
    expect(screen.getByTestId("demo-log").textContent).toContain("No sync activity yet");

    act(() => {
      emitSyncEvent({ kind: "running" });
      emitSyncEvent({ kind: "stage", reportId: "r1-long-id", type: "submit" });
      emitSyncEvent({ kind: "backoff", type: "submit", attempts: 2, delayMs: 4000, status: 503 });
    });

    const text = screen.getByTestId("demo-log").textContent ?? "";
    expect(text).toContain("sync started");
    expect(text).toContain("stage: submit (r1-long-)");
    expect(text).toContain("retry #2 in 4000 ms");

    act(() => fireEvent.click(screen.getByTestId("demo-log-clear")));
    expect(screen.getByTestId("demo-log").textContent).toContain("No sync activity yet");
  });

  it("resend with nothing recorded says so", async () => {
    render(<DemoToolbar />);
    fireEvent.click(screen.getByTestId("demo-toggle"));
    fireEvent.click(screen.getByTestId("demo-resend"));
    const result = await screen.findByTestId("demo-resend-result");
    expect(result.textContent).toBe("no recorded request yet");
  });

  it("warm-up pill shows API readiness from /api/v1/health", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
      ),
    );
    render(<DemoToolbar />);
    fireEvent.click(screen.getByTestId("demo-toggle"));
    const pill = await screen.findByTestId("demo-health");
    expect(pill.textContent).toContain("ready");
    expect(pill.textContent).toMatch(/ms/);
  });
});
