/** Dependency-free JPEG APP1/EXIF reader (phase 5, spec 6.6).
 *
 * Runs on the RAW capture file BEFORE `compressImage` - canvas re-encoding
 * drops every APP1 segment, so EXIF must be read here (and only here).
 * Extracts:
 *   - DateTimeOriginal (0x9003, Exif IFD) + OffsetTimeOriginal (0x9011,
 *     with 0x9010 OffsetTime as fallback) -> ISO-8601 capture time
 *   - GPS IFD (0x0001..0x0004)             -> decimal lat/lon
 *
 * Timezone policy (P5-3): explicit EXIF offset wins; otherwise the wall
 * time is interpreted in the DEVICE's timezone at parse time and tagged
 * `DEVICE_ASSUMED`. When EXIF is absent we return null - the device clock
 * is NEVER used to fabricate a capture time (D4).
 *
 * ~150 lines, zero npm dependencies (budget discipline): a full TIFF/IFD
 * walker for the tags we need, fail-soft everywhere (malformed bytes ->
 * null, never throws).
 */

export interface ExifResult {
  /** ISO-8601 with explicit offset, or ISO UTC when offset was assumed. */
  capturedAt: string | null;
  lat: number | null;
  lon: number | null;
  /** How `capturedAt`'s timezone was determined (null when no time). */
  tz: "EXIF_OFFSET" | "DEVICE_ASSUMED" | null;
}

interface IfdEntry {
  type: number;
  num: number;
  entryOffset: number;
}

const TYPE_SIZE: Record<number, number> = {
  1: 1, // ASCII
  2: 1, // BYTE
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  7: 1, // UNDEFINED
  9: 4, // SLONG
  10: 8, // SRATIONAL
};

/** Async entry point: parse EXIF out of a raw capture file. */
export async function parseExif(file: Blob): Promise<ExifResult | null> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return parseExifBytes(bytes);
  } catch {
    return null;
  }
}

/**
 * True when the JPEG carries an APP1 (EXIF) segment. Used by the privacy
 * tests to prove canvas re-encoding stripped EXIF from stored bytes.
 * Walks the real segment structure (entropy data is only reached after
 * SOS, so stuffed FFxx codes cannot cause false positives).
 */
export function hasApp1Segment(bytes: Uint8Array): boolean {
  return findApp1(bytes) >= 0;
}

/** Index of the APP1 marker (0xFFE1) or -1. */
function findApp1(bytes: Uint8Array): number {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return -1;
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = bytes[i + 1];
    if (marker === 0xff) {
      i += 1;
      continue; // fill byte
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue; // standalone markers
    }
    if (marker === 0xda || marker === 0xd9) return -1; // SOS/EOI: no APP1
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (len < 2) return -1;
    if (marker === 0xe1) return i;
    i += 2 + len;
  }
  return -1;
}

/** Synchronous core over raw bytes (unit-testable without File/Blob). */
export function parseExifBytes(bytes: Uint8Array): ExifResult | null {
  try {
    const app1 = findApp1(bytes);
    if (app1 < 0) return null;
    // APP1 layout: marker(2) length(2) "Exif\0\0"(6) TIFF...
    const sig = app1 + 4; // start of payload
    if (
      bytes[sig] !== 0x45 ||
      bytes[sig + 1] !== 0x78 ||
      bytes[sig + 2] !== 0x69 ||
      bytes[sig + 3] !== 0x66
    ) {
      return null; // not "Exif"
    }
    const tiff = sig + 6;
    if (tiff + 8 > bytes.length) return null;
    return parseTiff(bytes, tiff);
  } catch {
    return null;
  }
}

function parseTiff(bytes: Uint8Array, tiff: number): ExifResult | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const order = String.fromCharCode(bytes[tiff], bytes[tiff + 1]);
  if (order !== "II" && order !== "MM") return null;
  const le = order === "II";
  const u16 = (o: number) => view.getUint16(o, le);
  const u32 = (o: number) => view.getUint32(o, le);
  if (u16(tiff + 2) !== 42) return null;

  const readIfd = (offset: number): Map<number, IfdEntry> => {
    const out = new Map<number, IfdEntry>();
    if (offset < tiff || offset + 2 > bytes.length) return out;
    const count = u16(offset);
    if (offset + 2 + count * 12 + 4 > bytes.length) return out;
    for (let k = 0; k < count; k++) {
      const e = offset + 2 + k * 12;
      out.set(u16(e), { type: u16(e + 2), num: u32(e + 4), entryOffset: e });
    }
    return out;
  };

  const valueArea = (en: IfdEntry): number => {
    const size = (TYPE_SIZE[en.type] ?? 0) * en.num;
    if (size <= 4) return en.entryOffset + 8;
    return tiff + u32(en.entryOffset + 8);
  };

  const ascii = (en: IfdEntry | undefined): string | null => {
    if (!en || en.type !== 1 || en.num < 1) return null;
    const start = valueArea(en);
    if (start < 0 || start + en.num > bytes.length) return null;
    let s = "";
    for (let k = 0; k < en.num; k++) {
      const b = bytes[start + k];
      if (b === 0) break;
      s += String.fromCharCode(b);
    }
    return s.length ? s : null;
  };

  const rationals = (en: IfdEntry | undefined): number[] | null => {
    if (!en || en.type !== 5 || en.num < 1) return null;
    const start = valueArea(en);
    const out: number[] = [];
    for (let k = 0; k < en.num; k++) {
      const o = start + k * 8;
      if (o + 8 > bytes.length) return null;
      const num = u32(o);
      const den = u32(o + 4);
      out.push(den === 0 ? 0 : num / den);
    }
    return out;
  };

  const longValue = (en: IfdEntry | undefined): number | null => {
    if (!en) return null;
    if (en.type === 4 && en.num >= 1) return u32(valueArea(en));
    if (en.type === 3 && en.num >= 1) return u16(valueArea(en));
    return null;
  };

  const ifd0 = readIfd(tiff + u32(tiff + 4));
  const exifPtr = longValue(ifd0.get(0x8769)); // Exif IFD pointer
  const gpsPtr = longValue(ifd0.get(0x8825)); // GPS IFD pointer
  const exifIfd = exifPtr != null ? readIfd(tiff + exifPtr) : new Map();
  const gpsIfd = gpsPtr != null ? readIfd(tiff + gpsPtr) : new Map();

  // --- capture time: 0x9003 DateTimeOriginal; offset 0x9011 (fix P5-5.1:
  // 0x8828 is OECF, NOT an offset tag), 0x9010 OffsetTime as fallback.
  const rawDate =
    ascii(exifIfd.get(0x9003)) ?? ascii(ifd0.get(0x9003)) ?? null;
  const rawOffset =
    ascii(exifIfd.get(0x9011)) ??
    ascii(ifd0.get(0x9011)) ??
    ascii(exifIfd.get(0x9010)) ??
    ascii(ifd0.get(0x9010)) ??
    null;

  let capturedAt: string | null = null;
  let tz: ExifResult["tz"] = null;
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(
    (rawDate ?? "").trim(),
  );
  if (m) {
    const [, y, mo, d, h, mi, s] = m.map(Number);
    const offset = (rawOffset ?? "").trim();
    if (/^[+-]\d{2}:\d{2}$/.test(offset)) {
      capturedAt = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}T${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}:${String(s).padStart(2, "0")}${offset}`;
      tz = "EXIF_OFFSET";
    } else {
      // No EXIF offset: interpret the wall time in the device timezone.
      capturedAt = new Date(y, mo - 1, d, h, mi, s).toISOString();
      tz = "DEVICE_ASSUMED";
    }
  }

  // --- GPS IFD: 0x0001 latRef, 0x0002 lat (3 rationals DMS), 0x0003/0x0004.
  let lat: number | null = null;
  let lon: number | null = null;
  const latRat = rationals(gpsIfd.get(0x0002));
  const lonRat = rationals(gpsIfd.get(0x0004));
  const dmsToDeg = (r: number[]): number => r[0] + r[1] / 60 + r[2] / 3600;
  if (latRat && latRat.length >= 3 && lonRat && lonRat.length >= 3) {
    let la = dmsToDeg(latRat.slice(0, 3));
    let lo = dmsToDeg(lonRat.slice(0, 3));
    if ((ascii(gpsIfd.get(0x0001)) ?? "N").trim().toUpperCase() === "S") la = -la;
    if ((ascii(gpsIfd.get(0x0003)) ?? "E").trim().toUpperCase() === "W") lo = -lo;
    if (Math.abs(la) <= 90 && Math.abs(lo) <= 180) {
      lat = Math.round(la * 1e6) / 1e6;
      lon = Math.round(lo * 1e6) / 1e6;
    }
  }

  if (capturedAt === null && lat === null && lon === null) return null;
  return { capturedAt, lat, lon, tz };
}
