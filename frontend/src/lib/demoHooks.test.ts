/** Phase 6: zero-cost demo fault-injection registry. */
import { afterEach, describe, expect, it } from "vitest";
import {
  fireDemoFault,
  hasDemoFaultHook,
  setDemoFaultHook,
} from "./demoHooks";

afterEach(() => {
  setDemoFaultHook(null);
});

describe("demoHooks registry", () => {
  it("returns null (pass-through) when no hook is registered", () => {
    expect(hasDemoFaultHook()).toBe(false);
    expect(fireDemoFault({ url: "/api/v1/reports/x", method: "PUT" })).toBeNull();
  });

  it("delegates to the registered hook and unregisters cleanly", () => {
    setDemoFaultHook((ctx) =>
      ctx.method === "PUT" ? { kind: "offline" } : null,
    );
    expect(hasDemoFaultHook()).toBe(true);
    expect(fireDemoFault({ url: "/u", method: "PUT" })).toEqual({ kind: "offline" });
    expect(fireDemoFault({ url: "/u", method: "GET" })).toBeNull();

    setDemoFaultHook(null);
    expect(hasDemoFaultHook()).toBe(false);
    expect(fireDemoFault({ url: "/u", method: "PUT" })).toBeNull();
  });
});
