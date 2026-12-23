/**
 * Plain-text receipt summary for WhatsApp / copy (Tier 1).
 *
 * Pure: no DOM, no catalog lookup. Callers pass already-labelled district
 * and crop strings. The function reads only the allowlisted fields, so a
 * wider object that also carries phone, name, village, survey, GPS or a
 * token cannot leak them into the string or into a wa.me query.
 *
 * SHA-256 values are shortened to 12 hex characters. The full hash, the
 * upload token, and any coordinates are never included.
 */

export interface SharePacket {
  id: string;
  district: string;
  crop: string;
  damageObservedAt: string;
  hasReceipt: boolean;
  /** Full client SHA-256 hex strings. Only a 12-char prefix is emitted. */
  photoShas: string[];
}

const REMINDER =
  "PMFBY localised calamity and post-harvest losses are reported within 72 hours in the Crop Insurance App, with geotagged photos. Ordinary yield loss is area-based. This message is not an official report.";

export function shareText(packet: SharePacket): string {
  const lines = [
    "Crop damage evidence",
    `Report ID: ${packet.id}`,
    `District: ${packet.district}`,
    `Crop: ${packet.crop}`,
    `Damage observed: ${packet.damageObservedAt}`,
    `Server receipt: ${packet.hasReceipt ? "received" : "not yet received"}`,
    "Photos:",
    ...packet.photoShas.map((sha) => `- ${sha.slice(0, 12)}`),
    REMINDER,
  ];
  return lines.join("\n");
}

/** WhatsApp share. AbortError (user dismissed the sheet) is silent. */
export async function shareViaWhatsApp(text: string): Promise<void> {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  if (nav && typeof nav.share === "function") {
    try {
      await nav.share({ text });
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    }
  }
  const url = `https://wa.me/?text=${encodeURIComponent(text)}`;
  window.open(url, "_blank", "noopener,noreferrer");
}
