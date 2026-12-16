import { describe, expect, it } from "vitest";
import en from "../i18n/en.json";
import hi from "../i18n/hi.json";
import or from "../i18n/or.json";
import { CROP_TYPES, ODISHA_DISTRICTS } from "../data/districts";

type Cat = Record<string, unknown>;
const cats: Array<[string, Cat]> = [
  ["en", en as unknown as Cat],
  ["hi", hi as unknown as Cat],
  ["or", or as unknown as Cat],
];
const keysOf = (c: Cat) => Object.keys(c).filter((k) => k !== "__meta__").sort();

describe("i18n catalog parity (no raw enum codes can reach farmer UI)", () => {
  it("en, hi and or expose identical key sets", () => {
    expect(keysOf(hi as Cat)).toEqual(keysOf(en as Cat));
    expect(keysOf(or as Cat)).toEqual(keysOf(en as Cat));
  });

  it("every Odisha district code has a label in all three locales", () => {
    for (const d of ODISHA_DISTRICTS) {
      for (const [name, cat] of cats) {
        expect(cat[`district.${d.code}`], `${name}: district.${d.code}`).toBeTruthy();
      }
    }
  });

  it("every crop type has a label in all three locales", () => {
    for (const c of CROP_TYPES) {
      for (const [name, cat] of cats) {
        expect(cat[`crop.${c}`], `${name}: crop.${c}`).toBeTruthy();
      }
    }
  });

  it("window/claim/tenure/photo-kind/capture labels exist everywhere", () => {
    const required = [
      "window.NOT_APPLICABLE",
      "window.REPORTED_IN_TIME",
      "window.REPORTED_LATE",
      "window.STILL_OPEN",
      "window.PASSED",
      "claim.INSURED_PMFBY",
      "claim.UNINSURED_RELIEF",
      "tenure.OWNER",
      "tenure.TENANT",
      "tenure.SHARECROPPER",
      "photo.kind.WIDE",
      "photo.kind.CLOSEUP",
      "photo.kind.LANDMARK",
      "capture.CAMERA_BUTTON",
      "capture.FILE_BUTTON",
      "capture.UNKNOWN",
    ];
    for (const key of required) {
      for (const [name, cat] of cats) {
        expect(cat[key], `${name}: ${key}`).toBeTruthy();
      }
    }
  });

  it("no label value is the raw uppercase code itself", () => {
    for (const [name, cat] of cats) {
      for (const key of keysOf(cat)) {
        const value = cat[key];
        if (typeof value !== "string") continue;
        if (/^[A-Z][A-Z0-9_]*$/.test(value) && key.split(".").pop() === value) {
          throw new Error(`${name}: ${key} renders raw code "${value}"`);
        }
      }
    }
  });

  it("hi and or are flagged NEEDS NATIVE SPEAKER REVIEW with today's last_checked", () => {
    for (const [name, cat] of cats.slice(1)) {
      const meta = cat.__meta__ as Record<string, string>;
      expect(meta.status, name).toBe("NEEDS NATIVE SPEAKER REVIEW");
      expect(meta.last_checked, name).toBe("2026-12-16");
    }
    expect((en as unknown as Cat).__meta__).toBeTruthy();
  });

  it("D5 policy copy carries the verified sources", () => {
    for (const [name, cat] of cats) {
      expect(String(cat["policy.source_pmfby"]), name).toContain("PRID 2191224");
      expect(String(cat["policy.source_odisha"]), name).toContain("3654.pdf");
      expect(String(cat["policy.odisha_33"]), name).toContain("33%");
      expect(String(cat["consent.version"]), name).toContain("2026-12-16.2");
    }
  });
});
