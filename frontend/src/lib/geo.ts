/** Device GPS for the report screen. No new dependencies.

 * A missing, denied, or late fix never blocks capture. EXIF coordinates
 * always win over a device fix. Android's zeroed GPS (0, 0) is not a fix.
 */

export type LocationSource = "device" | "exif" | "none";

export interface DeviceFix {
  latitude: number;
  longitude: number;
  accuracy_m: number | null;
  location_fix_at: string;
}

export interface ChosenLocation {
  lat?: number;
  lon?: number;
  accuracy_m?: number;
  location_fix_at?: string;
  location_source: LocationSource;
}

const STALE_MS = 2 * 60 * 1000;

export function isUsableCoord(lat: number, lon: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return false;
  // Null Island, including Android's zeroed-GPS bug.
  if (Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6) return false;
  return true;
}

/** EXIF point if it is a real fix, else the device fix, else none. */
export function chooseLocation(args: {
  exifLat?: number | null;
  exifLon?: number | null;
  device?: DeviceFix | null;
}): ChosenLocation {
  const { exifLat, exifLon, device } = args;
  if (
    exifLat != null &&
    exifLon != null &&
    isUsableCoord(exifLat, exifLon)
  ) {
    return { lat: exifLat, lon: exifLon, location_source: "exif" };
  }
  if (device && isUsableCoord(device.latitude, device.longitude)) {
    return {
      lat: device.latitude,
      lon: device.longitude,
      accuracy_m: device.accuracy_m ?? undefined,
      location_fix_at: device.location_fix_at,
      location_source: "device",
    };
  }
  return { location_source: "none" };
}

/** Keep a sharp recent fix. A coarse bounce replaces it only after 2 minutes. */
export function preferDeviceFix(
  prev: DeviceFix | null,
  next: DeviceFix,
  nowMs: number,
  staleMs = STALE_MS,
): DeviceFix {
  if (!isUsableCoord(next.latitude, next.longitude)) return prev ?? next;
  if (!prev || !isUsableCoord(prev.latitude, prev.longitude)) return next;
  const prevAt = Date.parse(prev.location_fix_at);
  if (!Number.isFinite(prevAt) || nowMs - prevAt > staleMs) return next;
  const prevAcc = prev.accuracy_m ?? Number.POSITIVE_INFINITY;
  const nextAcc = next.accuracy_m ?? Number.POSITIVE_INFINITY;
  if (nextAcc <= prevAcc) return next;
  return prev;
}

export function shouldBackfill(photo: {
  locationSource?: string;
  lat?: number | null;
}): boolean {
  if (photo.locationSource === "exif" || photo.locationSource === "device") return false;
  if (photo.locationSource === "none") return true;
  // Legacy row: coordinates already stored came from EXIF. Do not overwrite.
  return photo.lat == null;
}

let current: DeviceFix | null = null;
let watchId: number | null = null;

export function getDeviceFix(): DeviceFix | null {
  return current;
}

/** Test hook. Production code only writes through watchPosition. */
export function setDeviceFixForTests(fix: DeviceFix | null): void {
  current = fix;
}

export function startWatch(): void {
  if (typeof navigator === "undefined" || !navigator.geolocation?.watchPosition) return;
  if (watchId != null) return;
  try {
    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        if (!isUsableCoord(lat, lon)) return;
        const next: DeviceFix = {
          latitude: lat,
          longitude: lon,
          accuracy_m: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
          location_fix_at: new Date(pos.timestamp || Date.now()).toISOString(),
        };
        current = preferDeviceFix(current, next, Date.now());
      },
      () => {
        // Denied, timeout, or unavailable. Capture stays enabled.
      },
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 },
    );
  } catch {
    watchId = null;
  }
}

export function stopWatch(): void {
  if (watchId != null && typeof navigator !== "undefined" && navigator.geolocation?.clearWatch) {
    navigator.geolocation.clearWatch(watchId);
  }
  watchId = null;
}
