/** Programmatic EXIF-bearing JPEG for the E2E suite (phase 6, carry-forward #2).
 *
 * Builds a real APP1 segment by hand (same byte layout as exif.test.ts) and
 * splices it into a decodable 1x1 JPEG, so Chromium's canvas re-encode has
 * something to strip. Expected values asserted by the spec:
 *   DateTimeOriginal 2026:02:01 10:00:00 + OffsetTimeOriginal +05:30
 *     -> 2026-02-01T04:30:00Z in the DB
 *   GPS 19d48'36"N 85d49'48"E -> lat 19.81, lon 85.83
 */
import { writeFileSync } from "node:fs";

type Entry =
  | { tag: number; type: 1; num: number; value: string }
  | { tag: number; type: 4; num: number; value: number }
  | { tag: number; type: 5; num: number; value: number[] };

const ascii = (tag: number, text: string): Entry => ({
  tag,
  type: 1,
  num: text.length + 1,
  value: text,
});

/** Three DMS rationals flattened as [d,1, m,1, sN,sD]. */
const dms = (d: number, m: number, s: number): number[] => [
  d, 1, m, 1, Math.round(s * 1000), 1000,
];

/** Minimal JPEG: SOI + APP1("Exif\0\0" + TIFF IFD0[+ExifIFD+GPS IFD]) + EOI. */
function buildExifOnlyJpeg(): Uint8Array {
  const le = true;
  const w16 = (v: number): number[] => [v & 0xff, (v >> 8) & 0xff];
  const w32 = (v: number): number[] => [
    v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff,
  ];
  const typeSize = (t: number): number =>
    ({ 1: 1, 3: 2, 4: 4, 5: 8 } as Record<number, number>)[t] ?? 1;
  const valueBytes = (e: Entry): number[] => {
    if (e.type === 1) return [...e.value].map((c) => c.charCodeAt(0)).concat(0);
    if (e.type === 5) return e.value.flatMap((v) => w32(v));
    if (e.type === 4) return w32(e.value);
    return [];
  };
  const writeIfd = (entries: Entry[], extraStart: number): [number[], number] => {
    const out: number[] = [...w16(entries.length)];
    let cur = extraStart;
    for (const e of entries) {
      const size = typeSize(e.type) * e.num;
      const vb = valueBytes(e);
      out.push(...w16(e.tag), ...w16(e.type), ...w32(e.num));
      if (size <= 4) {
        const padded = [...vb];
        while (padded.length < 4) padded.push(0);
        out.push(...padded.slice(0, 4));
      } else {
        out.push(...w32(cur));
        cur += vb.length;
      }
    }
    out.push(...w32(0));
    return [out, cur];
  };

  const exif: Entry[] = [
    ascii(0x9003, "2026:02:01 10:00:00"), // DateTimeOriginal
    ascii(0x9011, "+05:30"), // OffsetTimeOriginal (phase-5 fix: 0x9011!)
  ];
  // EXIF GPS tags (standard, matches src/lib/exif.ts): 1=LatRef, 2=Lat,
  // 3=LonRef, 4=Lon. RATIONAL count = 3 (d, m, s triples).
  const gps: Entry[] = [
    ascii(0x0001, "N"), // GPSLatitudeRef
    { tag: 0x0002, type: 5, num: 3, value: dms(19, 48, 36) }, // GPSLatitude
    ascii(0x0003, "E"), // GPSLongitudeRef
    { tag: 0x0004, type: 5, num: 3, value: dms(85, 49, 48) }, // GPSLongitude
  ];

  const pointers: Entry[] = [
    { tag: 0x8769, type: 4, num: 1, value: 0 }, // ExifIFD pointer
    { tag: 0x8825, type: 4, num: 1, value: 0 }, // GPS IFD pointer
  ];
  const ifd0Entries = pointers;
  const ifd0Len = 2 + ifd0Entries.length * 12 + 4;
  const exifLen = 2 + exif.length * 12 + 4;
  const gpsLen = 2 + gps.length * 12 + 4;
  const exifBase = 8 + ifd0Len;
  const gpsBase = exifBase + exifLen;
  const valueBase = gpsBase + gpsLen;
  const patched: Entry[] = ifd0Entries.map((e): Entry => {
    if (e.tag === 0x8769) return { tag: e.tag, type: 4, num: 1, value: exifBase };
    if (e.tag === 0x8825) return { tag: e.tag, type: 4, num: 1, value: gpsBase };
    return e;
  });

  const [ifd0Bytes, afterIfd0] = writeIfd(patched, valueBase);
  const [exifBytes, afterExif] = writeIfd(exif, afterIfd0);
  const [gpsBytes] = writeIfd(gps, afterExif);

  const valueArea: number[] = [];
  for (const e of [...patched, ...exif, ...gps]) {
    if (typeSize(e.type) * e.num > 4) valueArea.push(...valueBytes(e));
  }

  const tiff: number[] = [
    0x49, 0x49, // II
    ...w16(42),
    ...w32(8),
    ...ifd0Bytes,
    ...exifBytes,
    ...gpsBytes,
    ...valueArea,
  ];
  const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
  const segLen = payload.length + 2;
  const parts: number[] = [
    0xff, 0xd8, // SOI
    0xff, 0xe1, (segLen >> 8) & 0xff, segLen & 0xff, ...payload,
    0xff, 0xd9, // EOI
  ];
  return new Uint8Array(parts);
}

/** Decodable 1x1 baseline JPEG (from exif.test.ts) - canvas must accept it. */
const ONE_X_ONE_JPEG = Uint8Array.from(
  Buffer.from(
    "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRof" +
      "Hh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAAB" +
      "AAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
    "base64",
  ),
);

/** Insert the APP1 segment right after SOI (same splice as exif.test.ts). */
function spliceApp1(base: Uint8Array, exifSource: Uint8Array): Uint8Array {
  const segLen = ((exifSource[4] << 8) | exifSource[5]) + 2;
  const seg = exifSource.slice(2, 2 + segLen);
  const out = new Uint8Array(base.length + seg.length);
  out.set(base.slice(0, 2), 0);
  out.set(seg, 2);
  out.set(base.slice(2), 2 + segLen);
  return out;
}

/** The full fixture: decodable JPEG carrying a real APP1 EXIF segment. */
export function exifJpegBytes(): Buffer {
  return Buffer.from(spliceApp1(ONE_X_ONE_JPEG, buildExifOnlyJpeg()));
}

/** Write the fixture to disk for setInputFiles(); returns the path. */
export function writeExifJpeg(filePath: string): string {
  writeFileSync(filePath, exifJpegBytes());
  return filePath;
}

/**
 * Walk JPEG segments from SOI; returns true when ANY APP1 (0xFFE1, EXIF)
 * segment exists before SOS. Used to prove the stored/uploaded bytes had
 * their EXIF stripped by the canvas re-encode (jsdom skip closed here).
 */
export function hasApp1Segment(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let i = 2;
  while (i + 3 < bytes.length) {
    if (bytes[i] !== 0xff) return false; // desynced - not a valid stream
    const marker = bytes[i + 1];
    if (marker === 0xff) {
      i += 1; // fill byte
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    if (marker === 0xda) return false; // SOS reached, no APP1 seen
    if (marker === 0xd9) return false; // EOI
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (marker === 0xe1) return true; // APP1 = EXIF carrier
    i += 2 + len;
  }
  return false;
}
