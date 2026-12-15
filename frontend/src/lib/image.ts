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
 * Minimal EXIF DateTimeOriginal reader (phase 5 will fold this into trust
 * signals). Returns null when absent - "capture time unknown".
 */
export function readExifCapturedAt(_file: Blob): string | null {
  // TODO(phase 5): parse JPEG APP1 before compression; see spec section 6.6.
  return null;
}
