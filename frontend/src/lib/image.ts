/** Camera/file capture helpers.

Compression target ~300 KB (spec section 8) so photos queue fast on a weak
connection. createImageBitmap with imageOrientation:"from-image" applies EXIF
orientation before we draw - canvas itself would ignore it.
*/

const TARGET_BYTES = 300 * 1024;

export async function compressImage(file: Blob, targetBytes = TARGET_BYTES): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D unavailable");
    let scale = 1;
    for (;;) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((res) =>
        canvas.toBlob(res, "image/jpeg", 0.82),
      );
      if (!blob) throw new Error("Image compression failed");
      if (blob.size <= targetBytes || scale <= 0.25) return blob;
      scale *= 0.85;
    }
  } finally {
    bitmap.close();
  }
}

/**
 * Phase 5 seam (was a TODO stub): read EXIF capture time from the RAW file
 * BEFORE `compressImage` strips every APP1 segment through the canvas.
 * Returns null when EXIF is absent or unreadable - the device clock is
 * never substituted (D4). Full result (GPS + tz policy) via `parseExif`.
 */
export async function readExifCapturedAt(file: Blob): Promise<string | null> {
  const { parseExif } = await import("./exif");
  return (await parseExif(file))?.capturedAt ?? null;
}

/** Re-exported for the privacy tests (canvas re-encode must drop APP1). */
export { hasApp1Segment } from "./exif";
