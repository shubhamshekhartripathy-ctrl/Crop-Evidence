import { describe, expect, it } from "vitest";
import { parsePath } from "./router";

describe("parsePath", () => {
  it("routes the public landing page, the report shell, officer, and packets", () => {
    expect(parsePath("/")).toEqual({ name: "home" });
    expect(parsePath("/report")).toEqual({ name: "report" });
    expect(parsePath("/report/")).toEqual({ name: "report" });
    expect(parsePath("/officer")).toEqual({ name: "officer" });
    expect(parsePath("/officer/")).toEqual({ name: "officer" });
    expect(parsePath("/packet/abc-123")).toEqual({ name: "packet", id: "abc-123" });
  });

  it("sends unknown paths to the landing page, not a blank screen", () => {
    expect(parsePath("/nope")).toEqual({ name: "home" });
    expect(parsePath("/report/extra")).toEqual({ name: "home" });
  });
});
