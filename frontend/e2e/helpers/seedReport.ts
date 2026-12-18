/** API-side report seeding for specs that need a report without driving the
 *  full farmer UI (officer smoke test). Speaks the REAL farmer protocol:
 *  PUT /reports/{id} (client-generated id) -> PUT photo -> POST submit.
 *  All calls need the device X-Upload-Token header. */
import { createHash, randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { exifJpegBytes } from "./exifJpeg";

const UPLOAD_TOKEN = "e2e-upload-token-0123456789abcdef0123456789";
const SEED_EVENT_ID = "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b";

/** Create + photo + submit a report; returns its id. */
export async function seedSubmittedReport(
  request: APIRequestContext,
): Promise<string> {
  const headers = { "X-Upload-Token": UPLOAD_TOKEN };
  const reportId = randomUUID();

  const put = await request.put(`/api/v1/reports/${reportId}`, {
    headers,
    data: {
      event_id: SEED_EVENT_ID,
      farmer_name: "E2E Seed Farmer",
      phone: "9876500001",
      district: "PURI",
      village: "E2E village",
      survey_number: "99/1",
      tenure: "OWNER",
      crop_type: "PADDY",
      claim_type: "INSURED_PMFBY",
      damage_observed_at: "2026-12-11T09:00:00+05:30",
      damaged_area_acres: 1.5,
      estimated_loss_pct: 40,
      filed_by_helper: false,
      submitted_locale: "en",
      consent_at: "2026-12-11T09:00:00+05:30",
      consent_version: "2026-12-16.2",
    },
  });
  if (!put.ok()) {
    throw new Error(`create failed: ${put.status()} ${await put.text()}`);
  }

  // WIDE photo with EXIF (DateTimeOriginal + GPS) - trust flags light up.
  const bytes = exifJpegBytes();
  const sha = createHash("sha256").update(bytes).digest("hex");
  const photoId = randomUUID();
  const photo = await request.put(
    `/api/v1/reports/${reportId}/photos/${photoId}`,
    {
      headers,
      multipart: {
        file: {
          name: "seed-wide.jpg",
          mimeType: "image/jpeg",
          buffer: bytes,
        },
        kind: "WIDE",
        client_sha256: sha,
        capture_source: "FILE_BUTTON",
        captured_at: "2026-02-01T04:30:00+00:00",
        location_lat: "19.81",
        location_lon: "85.83",
      },
    },
  );
  if (!photo.ok()) {
    throw new Error(`photo failed: ${photo.status()} ${await photo.text()}`);
  }

  const submit = await request.post(`/api/v1/reports/${reportId}/submit`, {
    headers,
    data: { photo_ids: [photoId] },
  });
  if (!submit.ok()) {
    throw new Error(`submit failed: ${submit.status()} ${await submit.text()}`);
  }

  return reportId;
}
