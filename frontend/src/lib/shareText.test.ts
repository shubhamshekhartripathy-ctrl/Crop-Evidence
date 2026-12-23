import { describe, expect, it } from "vitest";
import { shareText, type SharePacket } from "./shareText";

const FULL_SHA = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

describe("shareText", () => {
  it("includes the receipt facts and a 12-char SHA prefix, and nothing else", () => {
    const packet = {
      id: "11111111-2222-4333-8444-555555555555",
      district: "Puri",
      crop: "Paddy",
      damageObservedAt: "2026-12-14T10:00:00+05:30",
      hasReceipt: true,
      photoShas: [FULL_SHA],
      // Present on the object on purpose. Must not be read.
      phone: "9990001112",
      farmerName: "SECRET-NAME",
      village: "SECRET-VILLAGE",
      surveyNumber: "SURVEY-77",
      gps: "19.111,85.222",
      uploadToken: "TOKEN-SECRET-XYZ",
    } as SharePacket;

    const text = shareText(packet);

    expect(text).toContain("11111111-2222-4333-8444-555555555555");
    expect(text).toContain("Puri");
    expect(text).toContain("Paddy");
    expect(text).toContain("2026-12-14T10:00:00+05:30");
    expect(text).toContain("Server receipt: received");
    expect(text).toContain("abcdef012345");
    expect(text).toContain("72 hours");
    expect(text).toContain("Crop Insurance App");
    expect(text).toContain("geotagged photos");
    expect(text).toContain("area-based");

    expect(text).not.toContain(FULL_SHA);
    expect(text).not.toContain("9990001112");
    expect(text).not.toContain("SECRET-NAME");
    expect(text).not.toContain("SECRET-VILLAGE");
    expect(text).not.toContain("SURVEY-77");
    expect(text).not.toContain("19.111,85.222");
    expect(text).not.toContain("TOKEN-SECRET-XYZ");
  });

  it("says when the server has not receipted the report", () => {
    const text = shareText({
      id: "rep",
      district: "Cuttack",
      crop: "Maize",
      damageObservedAt: "2026-01-01T00:00:00Z",
      hasReceipt: false,
      photoShas: [],
    });
    expect(text).toContain("not yet received");
    expect(text).not.toContain("http://");
    expect(text).not.toContain("localhost");
  });
});
