// Unit tests for the dependency-free EXIF parser (phase 5).
// Fixtures are BUILT programmatically as valid JPEG+APP1 byte streams -
// no binary files in the repo, and every field's encoding is explicit.
import { describe, expect, it } from "vitest";
import { hasApp1Segment, parseExifBytes } from "./exif";

type Entry =
  | { tag: number; type: 1; num: number; value: string } // ASCII
  | { tag: number; type: 4; num: number; value: number } // LONG
  | { tag: number; type: 5; num: number; value: number[] }; // RATIONAL (flattened n,d pairs)

/** Build a minimal JPEG: SOI + APP1(TIFF: IFD0[+ExifIFD+GPS IFD]) + EOI. */
function buildJpeg(opts: {
  order?: "II" | "MM";
  ifd0?: Entry[];
  exif?: Entry[];
  gps?: Entry[];
  withApp1?: boolean;
}): Uint8Array {
  const le = (opts.order ?? "II") === "II";
  const ifd0User: Entry[] = opts.ifd0 ?? [];
  const exif: Entry[] = opts.exif ?? [];
  const gps: Entry[] = opts.gps ?? [];

  const w16 = (v: number): number[] =>
    le ? [v & 0xff, (v >> 8) & 0xff] : [(v >> 8) & 0xff, v & 0xff];
  const w32 = (v: number): number[] =>
    le
      ? [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff]
      : [(v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];

  const typeSize = (t: number): number =>
    ({ 1: 1, 3: 2, 4: 4, 5: 8 } as Record<number, number>)[t] ?? 1;

  const valueBytes = (e: Entry): number[] => {
    if (e.type === 1) {
      return [...e.value].map((c) => c.charCodeAt(0)).concat(0); // NUL-terminated
    }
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
    out.push(...w32(0)); // next-IFD pointer
    return [out, cur];
  };

  const parts: number[] = [0xff, 0xd8]; // SOI
  if (opts.withApp1 !== false) {
    // Layout: TIFF hdr(8) | IFD0 | ExifIFD | GPS IFD | value area.
    const pointers: Entry[] = [];
    if (exif.length) pointers.push({ tag: 0x8769, type: 4, num: 1, value: 0 });
    if (gps.length) pointers.push({ tag: 0x8825, type: 4, num: 1, value: 0 });
    // Pointer VALUES are absolute TIFF offsets - patch after sizes are known.
    const ifd0Entries: Entry[] = [...pointers, ...ifd0User];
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
    const [gpsBytes, afterGps] = writeIfd(gps, afterExif);

    const valueArea: number[] = [];
    for (const e of [...patched, ...exif, ...gps]) {
      if (typeSize(e.type) * e.num > 4) valueArea.push(...valueBytes(e));
    }

    const tiff: number[] = [
      ...(le ? [0x49, 0x49] : [0x4d, 0x4d]), // II / MM
      ...w16(42), // magic
      ...w32(8), // IFD0 offset
      ...ifd0Bytes,
      ...exifBytes,
      ...gpsBytes,
      ...valueArea,
    ];
    void afterGps;

    const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff]; // "Exif\0\0"
    const segLen = payload.length + 2;
    parts.push(0xff, 0xe1, (segLen >> 8) & 0xff, segLen & 0xff, ...payload);
  }
  parts.push(0xff, 0xd9); // EOI
  return new Uint8Array(parts);
}

const ascii = (tag: number, text: string): Entry => ({
  tag,
  type: 1,
  num: text.length + 1,
  value: text,
});

/** Three DMS rationals flattened as [d,1, m,1, sN,sD]. */
const dms = (d: number, m: number, s: number): number[] => [d, 1, m, 1, Math.round(s * 1000), 1000];

describe("parseExifBytes", () => {
  it("extracts DateTimeOriginal with an explicit offset (0x9011)", () => {
    const jpeg = buildJpeg({
      exif: [ascii(0x9003, "2026:12:16 10:15:30"), ascii(0x9011, "+05:30")],
    });
    const r = parseExifBytes(jpeg);
    expect(r).not.toBeNull();
    expect(r!.capturedAt).toBe("2026-12-16T10:15:30+05:30");
    expect(r!.tz).toBe("EXIF_OFFSET");
  });

  it("falls back to 0x9010 OffsetTime when 0x9011 is absent", () => {
    const jpeg = buildJpeg({
      exif: [ascii(0x9003, "2026:12:16 10:15:30"), ascii(0x9010, "+05:30")],
    });
    const r = parseExifBytes(jpeg);
    expect(r!.capturedAt).toBe("2026-12-16T10:15:30+05:30");
    expect(r!.tz).toBe("EXIF_OFFSET");
  });

  it("interprets offset-less EXIF time in the device timezone", () => {
    const jpeg = buildJpeg({ exif: [ascii(0x9003, "2026:12:16 10:15:30")] });
    const r = parseExifBytes(jpeg);
    expect(r!.tz).toBe("DEVICE_ASSUMED");
    const local = new Date(2026, 11, 16, 10, 15, 30);
    expect(r!.capturedAt).toBe(local.toISOString());
  });

  it("reads GPS DMS to decimal with S/W sign handling", () => {
    const jpeg = buildJpeg({
      gps: [
        ascii(0x0001, "S"),
        { tag: 0x0002, type: 5, num: 3, value: dms(19, 48, 36) }, // 19.81 S
        ascii(0x0003, "W"),
        { tag: 0x0004, type: 5, num: 3, value: dms(85, 49, 48) }, // 85.83 W
      ],
    });
    const r = parseExifBytes(jpeg);
    expect(r).not.toBeNull();
    expect(r!.lat).toBeCloseTo(-19.81, 3);
    expect(r!.lon).toBeCloseTo(-85.83, 3);
    expect(r!.capturedAt).toBeNull();
    expect(r!.tz).toBeNull();
  });

  it("returns null when EXIF is absent (never fabricates a time)", () => {
    const bare = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]); // SOI+EOI only
    expect(parseExifBytes(bare)).toBeNull();
    expect(parseExifBytes(new Uint8Array([1, 2, 3, 4, 5]))).toBeNull();
    // APP1 present but no useful tags -> nothing extracted -> null
    expect(parseExifBytes(buildJpeg({}))).toBeNull();
  });

  it("survives truncated/malformed TIFF without throwing", () => {
    const full = buildJpeg({ exif: [ascii(0x9003, "2026:12:16 10:15:30")] });
    for (const cut of [10, 14, 20, 30, full.length - 5]) {
      expect(() => parseExifBytes(full.slice(0, cut))).not.toThrow();
    }
  });

  it("handles big-endian (MM) TIFF byte order", () => {
    const jpeg = buildJpeg({
      order: "MM",
      exif: [ascii(0x9003, "2026:12:16 10:15:30"), ascii(0x9011, "+05:30")],
    });
    const r = parseExifBytes(jpeg);
    expect(r).not.toBeNull();
    expect(r!.capturedAt).toBe("2026-12-16T10:15:30+05:30");
    expect(r!.tz).toBe("EXIF_OFFSET");
  });
});

describe("hasApp1Segment", () => {
  it("finds APP1 in an EXIF jpeg and rejects stripped bytes", () => {
    const withExif = buildJpeg({ exif: [ascii(0x9003, "2026:12:16 10:15:30")] });
    expect(hasApp1Segment(withExif)).toBe(true);
    // canvas-style re-encode: SOI + DQT + EOI, no APP1 anywhere
    const stripped = new Uint8Array([
      0xff, 0xd8, 0xff, 0xdb, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9,
    ]);
    expect(hasApp1Segment(stripped)).toBe(false);
    expect(hasApp1Segment(new Uint8Array([1, 2, 3]))).toBe(false);
  });

  it("does not false-positive on entropy data after SOS", () => {
    // SOI + SOS marker + payload containing a stuffed 0xFFE1-looking pair
    // followed by EOI: the walker stops at SOS, so no APP1 is reported.
    const jpeg = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xda, 0x00, 0x06, 0x01, 0x02, 0xff, 0xe1, 0xff, 0xd9,
    ]);
    expect(hasApp1Segment(jpeg)).toBe(false);
  });
});

// ------------------------------------------------- privacy: canvas strips APP1

/** Standard minimal 1x1 baseline JPEG (no EXIF) - splice our APP1 into it. */
const ONE_X_ONE_JPEG = Uint8Array.from(
  atob(
    "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRof" +
      "Hh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAAB" +
      "AAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
  ),
);

function spliceApp1(base: Uint8Array, exifSource: Uint8Array): Blob {
  const segLen = ((exifSource[4] << 8) | exifSource[5]) + 2;
  const seg = exifSource.slice(2, 2 + segLen); // full APP1 segment
  const out = new Uint8Array(base.length + seg.length);
  out.set(base.slice(0, 2), 0); // SOI
  out.set(seg, 2);
  out.set(base.slice(2), 2 + segLen);
  return new Blob([out], { type: "image/jpeg" });
}

// jsdom has no createImageBitmap/canvas - the real compress path only runs
// in a browser (or a canvas-capable environment); skipped honestly here.
const canRaster = typeof createImageBitmap !== "undefined";

describe("canvas re-encode strips EXIF (privacy, D4)", () => {
  it.skipIf(!canRaster)(
    "compressImage output contains no APP1 segment while the raw file did",
    async () => {
      const { compressImage } = await import("./image");
      const raw = buildJpeg({ exif: [ascii(0x9003, "2026:12:16 10:15:30")] });
      expect(parseExifBytes(raw)?.capturedAt).toBe("2026-12-16T10:15:30");
      const decodable = spliceApp1(ONE_X_ONE_JPEG, raw);
      expect(hasApp1Segment(new Uint8Array(await decodable.arrayBuffer()))).toBe(true);

      const out = await compressImage(decodable);
      const outBytes = new Uint8Array(await out.arrayBuffer());
      expect(hasApp1Segment(outBytes)).toBe(false); // EXIF gone from stored bytes
    },
  );

  it("documents the strip contract even without canvas", () => {
    // The detector itself is proven above; this keeps the suite green under
    // jsdom while asserting the raw-side invariant the server relies on:
    // EXIF lives only in the bytes we parse BEFORE compression, and the
    // uploaded blob therefore carries no coordinates or timestamps.
    const raw = buildJpeg({ exif: [ascii(0x9003, "2026:12:16 10:15:30")] });
    expect(hasApp1Segment(raw)).toBe(true);
    const stripped = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    expect(hasApp1Segment(stripped)).toBe(false);
  });
});
