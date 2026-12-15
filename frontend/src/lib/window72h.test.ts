import { describe, expect, it } from "vitest";
import { compute72hStatus } from "./window72h";

// damage at 2026-12-01T04:30:00Z -> deadline 2026-12-04T04:30:00Z
const DAMAGE = "2026-12-01T04:30:00Z";
const BEFORE = new Date("2026-12-03T00:00:00Z");
const AFTER = new Date("2026-12-06T00:00:00Z");

describe("compute72hStatus (client mirror of app/domain.py)", () => {
  it("uninsured relief -> NOT_APPLICABLE", () => {
    expect(compute72hStatus("UNINSURED_RELIEF", DAMAGE, null, BEFORE)).toBe("NOT_APPLICABLE");
    expect(compute72hStatus("UNINSURED_RELIEF", DAMAGE, "2026-12-20T00:00:00Z", AFTER)).toBe(
      "NOT_APPLICABLE",
    );
  });

  it("intimated within 72h -> REPORTED_IN_TIME", () => {
    expect(compute72hStatus("INSURED_PMFBY", DAMAGE, "2026-12-02T00:00:00Z", BEFORE)).toBe(
      "REPORTED_IN_TIME",
    );
  });

  it("intimated after 72h -> REPORTED_LATE", () => {
    expect(compute72hStatus("INSURED_PMFBY", DAMAGE, "2026-12-05T00:00:00Z", AFTER)).toBe(
      "REPORTED_LATE",
    );
  });

  it("boundary: intimated exactly at the deadline is IN TIME", () => {
    expect(compute72hStatus("INSURED_PMFBY", DAMAGE, "2026-12-04T04:30:00Z", AFTER)).toBe(
      "REPORTED_IN_TIME",
    );
  });

  it("no intimation, window running -> STILL_OPEN", () => {
    expect(compute72hStatus("INSURED_PMFBY", DAMAGE, null, BEFORE)).toBe("STILL_OPEN");
  });

  it("no intimation, window over -> PASSED", () => {
    expect(compute72hStatus("INSURED_PMFBY", DAMAGE, null, AFTER)).toBe("PASSED");
  });

  it("accepts Date objects as well as ISO strings", () => {
    expect(
      compute72hStatus("INSURED_PMFBY", new Date(DAMAGE), new Date("2026-12-02T00:00:00Z"), BEFORE),
    ).toBe("REPORTED_IN_TIME");
  });
});
