/**
 * End-to-end proof of the offline EXIF report (Phase 6, assertions 2-5):
 * SW shell + precached fonts offline, EXIF-verified offline photo report,
 * packet honesty while unsynced, auto-sync on reconnect, DB-level captured_at
 * + lat/lon proof, and byte-level zero-APP1 verification of the stored photo.
 */
import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { exifJpegBytes } from "./helpers/exifJpeg";

const WIDE_JPEG = {
  name: "e2e-wide.jpg",
  mimeType: "image/jpeg",
  buffer: exifJpegBytes(),
};
const APP1_MARKER = Buffer.from([0xff, 0xe1]);
const E2E_DB = "/tmp/crop-e2e.db";

/** Direct DB read (sqlite via python3 stdlib) - the API has no raw-SQL route. */
function dbQuery(sql: string): unknown[][] {
  const out = execFileSync(
    "python3",
    [
      "-c",
      "import sqlite3,json,sys\n"
        + "c=sqlite3.connect('file:" + E2E_DB + "?mode=ro',uri=True)\n"
        + "c.execute('PRAGMA busy_timeout=5000')\n"
        + "print(json.dumps(c.execute(sys.argv[1]).fetchall(),default=str))\n",
      sql,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(out) as unknown[][];
}

test("offline shell + offline EXIF report + packet honesty + auto-sync + APP1 strip proof", async ({
  page,
}) => {
  test.setTimeout(300_000);

  // ---------- 1. demo shell (online) + SW activation ----------
  // /report is the installed app shell (Tier 1); "/" is the
  // lazy landing page, which is NOT precached.
  await page.goto("/report?demo=1");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect(
    page.getByRole("heading", { name: "Crop Damage Evidence Companion" }),
  ).toBeVisible();

  // SW precache: the two app fonts must be usable (cache-backed, later
  // asserted again while fully offline).
  const onlineFonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return [
      document.fonts.check("16px ArchivoBlack"),
      document.fonts.check("16px Inter"),
    ];
  });
  expect(onlineFonts).toEqual([true, true]);

  // Toolbar gate (demo=1): the 5 controls render only with the flag.
  await expect(page.getByTestId("demo-toggle")).toBeVisible();
  await page.getByTestId("demo-toggle").click();
  await expect(page.getByTestId("demo-panel")).toBeVisible();
  await expect(page.getByTestId("demo-offline")).toBeVisible();
  await expect(page.getByTestId("demo-503")).toBeVisible();
  await expect(page.getByTestId("demo-resend")).toBeVisible();

  // ---------- 2. go OFFLINE before the report exists ----------
  await page.context().setOffline(true);

  // Offline reload: the SW must serve the app shell from precache.
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Crop Damage Evidence Companion" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "New report" })).toBeVisible();
  const offlineFonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return document.fonts.check("16px ArchivoBlack");
  });
  expect(offlineFonts).toBe(true);

  // ---------- 3. offline EXIF report ----------
  await page.getByRole("button", { name: "New report" }).click();

  await page.getByLabel(/^Farmer/).fill("E2E Offline Farmer");
  await page.getByLabel(/^Phone number/).fill("9876543210");
  await page.locator("#f-district").selectOption("PURI"); // defaults to "—"
  await page.getByLabel(/^Village/).fill("Offline hamlet");
  await page.getByLabel(/^Survey/).fill("44/2");
  await page.locator("#f-damage").fill("2026-12-11T09:00:00");
  await page.locator("#f-acres").fill("2.5");
  await page.locator("#f-pct").fill("60");

  // WIDE photo: programmatic JPEG with EXIF (DateTimeOriginal + GPS).
  // Stable selector (Tier 1): desktop fine-pointer hides the capture input,
  // so positional nth() indexes shift. Target the slot's file input directly.
  await page.getByTestId("photo-file-WIDE").setInputFiles(WIDE_JPEG);
  // Local photo present (compress + EXIF parse done) - never click the
  // destructive "Retake / replace" action itself.
  await expect(page.getByRole("button", { name: "Retake / replace" })).toBeVisible();

  await page
    .getByRole("checkbox", { name: /I have read the notice above and agree/i })
    .check();
  await page.getByRole("button", { name: "Check before sending" }).click();
  // Stage 4: the draft is on this phone, and the helpline link is still there.
  await expect(page.getByTestId("unsent-banner")).toBeVisible();
  await expect(page.locator('a[href="tel:14447"]').first()).toBeVisible();

  // ---------- 4. freeze offline: honest not-received state ----------
  await expect(page.getByRole("button", { name: "Confirm & Send" })).toBeVisible();
  await page.getByRole("button", { name: "Confirm & Send" }).click();
  await expect(page.getByText("Not yet received by server")).toBeVisible();
  await page.getByRole("button", { name: "View evidence packet" }).click();
  await expect(page.getByTestId("packet-not-received")).toBeVisible();

  // ---------- 5. reconnect: boot/wake flush auto-syncs the outbox ----------
  await page.context().setOffline(false);
  await expect(page.getByTestId("packet-receipt")).toBeVisible({ timeout: 60_000 });
  // The draft id is minted by the app (View evidence packet -> /packet/{id}).
  const uuid = new URL(page.url()).pathname.split("/").pop() ?? "";
  expect(uuid).toMatch(/^[0-9a-f-]{36}$/);
  await expect(page.getByTestId("packet-report-id")).toHaveText(uuid);
  await expect(page.getByTestId("packet-sha-WIDE")).toHaveText(
    /^SHA-256: [0-9a-f]{64}$/,
  );
  const sha = (
    (await page.getByTestId("packet-sha-WIDE").textContent()) ?? ""
  ).replace(/^SHA-256:\s*/, "");

  // ---------- 6. DB-level proof of the EXIF-derived fields ----------
  const rows = dbQuery(
    "SELECT id, captured_at, location_lat, location_lon FROM photos WHERE report_id='"
      + uuid
      + "' AND kind='WIDE'",
  );
  expect(rows).toHaveLength(1);
  const [photoId, capturedAt, lat, lon] = rows[0] as [
    string,
    string,
    number,
    number,
  ];
  // DateTimeOriginal 2026:02:01 10:00:00 + OffsetTimeOriginal +05:30 → UTC.
  expect(String(capturedAt)).toMatch(/^2026-02-01[ T]04:30/);
  // 19°48'36"N 85°49'48"E → 19.81, 85.83 (±0.01).
  expect(lat).toBeCloseTo(19.81, 2);
  expect(lon).toBeCloseTo(85.83, 2);

  // ---------- 7. byte-level proof: SOI present, zero APP1 (EXIF stripped) ----------
  // Signed URL comes from the demo officer detail (same HMAC the farmer
  // packet would use; E2E has no access to the device upload token).
  const login = await page.request.post("/api/v1/auth/demo-login");
  expect(login.ok()).toBe(true);
  const { access_token } = (await login.json()) as { access_token: string };
  const detail = await page.request.get(`/api/v1/reports/${uuid}`, {
    headers: { Authorization: `Bearer ${access_token}` },
  });
  expect(
    detail.ok(),
    `detail status=${detail.status()} body=${await detail.text()}`,
  ).toBe(true);
  const detailJson = (await detail.json()) as {
    photos: Array<{ kind: string; url: string }>;
  };
  const wideUrl = detailJson.photos.find((p) => p.kind === "WIDE")?.url;
  expect(wideUrl).toBeTruthy();

  const bytesRes = await page.request.get(wideUrl!);
  expect(bytesRes.status()).toBe(200);
  const body = Buffer.from(await bytesRes.body());
  expect(body.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8])); // SOI
  expect(body.includes(APP1_MARKER)).toBe(false); // no EXIF segment at all
  expect(body.includes(Buffer.from("DateTimeOriginal", "ascii"))).toBe(false);
  expect(sha).toMatch(/^[0-9a-f]{64}$/);
});

// ---------- demo gate: ?demo=1 required for the toolbar ----------
test("demo toolbar stays hidden without ?demo=1", async ({ page }) => {
  await page.goto("/report");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect(page.getByTestId("demo-toggle")).toHaveCount(0);
  await page.goto("/report?demo=1");
  await expect(page.getByTestId("demo-toggle")).toBeVisible();
});
