import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chooseLocation,
  isUsableCoord,
  preferDeviceFix,
  setDeviceFixForTests,
  shouldBackfill,
  startWatch,
  stopWatch,
  getDeviceFix,
  type DeviceFix,
} from "./geo";

const sharp: DeviceFix = {
  latitude: 20.3,
  longitude: 85.8,
  accuracy_m: 10,
  location_fix_at: "2026-12-10T12:00:00.000Z",
};

afterEach(() => {
  stopWatch();
  setDeviceFixForTests(null);
  vi.unstubAllGlobals();
});

describe("coordinate selection", () => {
  it("rejects null island, NaN, and out-of-range EXIF", () => {
    expect(isUsableCoord(0, 0)).toBe(false);
    expect(isUsableCoord(1e-7, -1e-7)).toBe(false);
    expect(isUsableCoord(Number.NaN, 85)).toBe(false);
    expect(isUsableCoord(91, 0)).toBe(false);
    expect(chooseLocation({ exifLat: 0, exifLon: 0, device: sharp }).location_source).toBe("device");
    expect(chooseLocation({ exifLat: Number.NaN, exifLon: 85, device: null }).location_source).toBe("none");
  });

  it("never replaces an EXIF point with a device fix", () => {
    const chosen = chooseLocation({ exifLat: 19.81, exifLon: 85.83, device: sharp });
    expect(chosen).toEqual({ lat: 19.81, lon: 85.83, location_source: "exif" });
  });

  it("keeps a sharp fix and only accepts a coarse bounce after 2 minutes", () => {
    const coarse: DeviceFix = {
      latitude: 20.4,
      longitude: 85.9,
      accuracy_m: 500,
      location_fix_at: "2026-12-10T12:00:30.000Z",
    };
    const now = Date.parse("2026-12-10T12:00:30.000Z");
    expect(preferDeviceFix(sharp, coarse, now).accuracy_m).toBe(10);
    const later = Date.parse("2026-12-10T12:03:01.000Z");
    expect(preferDeviceFix(sharp, coarse, later).accuracy_m).toBe(500);
  });

  it("backfills only photos whose source is none", () => {
    expect(shouldBackfill({ locationSource: "none" })).toBe(true);
    expect(shouldBackfill({ locationSource: "exif", lat: 19.8 })).toBe(false);
    expect(shouldBackfill({ locationSource: "device", lat: 20.1 })).toBe(false);
    expect(shouldBackfill({ lat: 19.8 })).toBe(false);
    expect(shouldBackfill({})).toBe(true);
  });

  it("does not throw when geolocation is denied", () => {
    const watch = vi.fn((_ok: PositionCallback, err: PositionErrorCallback) => {
      err({ code: 1, message: "denied", PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
      return 7;
    });
    vi.stubGlobal("navigator", { geolocation: { watchPosition: watch, clearWatch: vi.fn() } });
    expect(() => startWatch()).not.toThrow();
    expect(getDeviceFix()).toBeNull();
    stopWatch();
  });
});
