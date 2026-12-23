/** Local-first data layer (Dexie/IndexedDB).

Storage per spec section 8: drafts, tokens and compressed photos live in
IndexedDB. Nothing is deleted before a submit receipt (spec: never mark a
report "Synced" or drop photo blobs before the POST /submit receipt).
*/
import Dexie, { type Table } from "dexie";

export type DraftState = "draft" | "queued" | "synced" | "error" | "gone";
export type PhotoState = "pending" | "synced" | "error" | "gone";
export type PhotoKind = "WIDE" | "CLOSEUP" | "LANDMARK";
export type CaptureSource = "CAMERA_BUTTON" | "FILE_BUTTON" | "UNKNOWN";
export type OutboxOpType = "create" | "photo" | "submit" | "intimation";

export interface Receipt {
  report_id: string;
  submitted_at: string | null;
  received_at: string;
  photo_count: number;
  window_72h_status: string;
}

export interface DraftRow {
  id: string; // client UUID -> reports.id
  eventId: string;
  payload: Record<string, unknown>; // validated creation payload (ReportCreate)
  token: string; // high-entropy upload token, generated on device
  frozen: boolean; // true once the user confirmed on the Review Screen (D1)
  state: DraftState;
  createdAt: string;
  updatedAt: string;
  receipt?: Receipt; // server receipt; presence == submit acknowledged
  intimation?: { intimatedAt: string; docketNumber: string };
}

export interface PhotoRow {
  id: string; // client UUID (stable per slot once assigned)
  reportId: string;
  kind: PhotoKind;
  blob: Blob; // compressed JPEG
  clientSha256: string;
  captureSource: CaptureSource;
  capturedAt?: string;
  exifCapturedAt?: string; // from EXIF DateTimeOriginal before compression (phase 5)
  gpsAccuracyM?: number;
  lat?: number;
  lon?: number;
  /** device | exif | none. Absent on rows saved before stage 4. */
  locationSource?: "device" | "exif" | "none";
  locationFixAt?: string;
  state: PhotoState;
}

export interface OutboxRow {
  seq?: number; // auto-increment
  reportId: string;
  type: OutboxOpType;
  photoId?: string; // for "photo"
  photoIds?: string[]; // for "submit" - the exact frozen set
  intimation?: { intimatedAt: string; docketNumber: string }; // for "intimation"
  attempts: number;
  nextAttemptAt: number; // epoch ms; backoff gate
  lastStatus?: number;
  lastError?: string;
  done: number; // 0 | 1 (booleans are not valid IndexedDB keys)
}

export interface MetaRow {
  key: string;
  value: unknown;
}

class CropEvidenceDB extends Dexie {
  drafts!: Table<DraftRow, string>;
  photos!: Table<PhotoRow, string>;
  outbox!: Table<OutboxRow, number>;
  meta!: Table<MetaRow, string>;

  constructor() {
    super("crop-evidence");
    this.version(1).stores({
      drafts: "id, updatedAt, state",
      photos: "id, reportId, [reportId+kind], state",
      outbox: "++seq, reportId, done, nextAttemptAt",
      meta: "key",
    });
  }
}

export const db = new CropEvidenceDB();

/** Best-effort persistent storage (spec section 8). */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    /* ignore */
  }
  return false;
}
