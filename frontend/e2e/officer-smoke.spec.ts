/** Phase 6 E2E smoke: officer demo login -> list -> detail trust panel ->
 *  map flood overlay toggle (SAMPLE polygons seeded at server start). */
import { expect, test, request as pwRequest } from "@playwright/test";
import { seedSubmittedReport } from "./helpers/seedReport";

test("officer demo login, report list, detail trust panel, map flood overlay", async ({
  page,
}) => {
  test.setTimeout(180_000);
  // Self-sufficient seed (this spec may run before offline-sync). Seeding
  // must hit FastAPI directly: the static preview server answers POST with
  // 405, so never reuse the page's baseURL (preview proxy) for the seed.
  const api = await pwRequest.newContext({ baseURL: "http://127.0.0.1:8000" });
  let reportId: string;
  try {
    reportId = await seedSubmittedReport(api);
  } finally {
    await api.dispose();
  }
  expect(reportId).toMatch(/^[0-9a-f-]{36}$/);

  // ---------- login (demo button present: VITE_DEMO_MODE build) ----------
  await page.goto("/officer");
  await page.getByTestId("demo-login-button").click();
  // Our seeded row (id prefix shown in first cell) - deterministic pick.
  const row = page
    .getByTestId("report-row")
    .filter({ hasText: reportId.slice(0, 8) });
  await expect(row).toBeVisible();

  // ---------- detail: trust panel from Phase 5 ----------
  // The row itself is inert; the trailing "Open" button selects the report.
  await page.getByTestId(`open-${reportId}`).click();
  await expect(page.getByTestId("officer-detail")).toBeVisible();
  await expect(page.getByTestId("trust-section")).toBeVisible();
  await expect(page.getByTestId("trust-disclaimer")).toBeVisible();
  await expect(page.getByTestId("flood-signal")).toBeVisible();
  // seeded report carries EXIF time + GPS flags -> badge/list consistency
  await expect(page.getByTestId("trust-badge").first()).toBeVisible();

  // ---------- map: flood overlay toggle + SAMPLE badge ----------
  await page.getByTestId("detail-back").click();
  await page.getByTestId("tab-map").click();
  await expect(page.getByTestId("officer-map-section")).toBeVisible();
  await page.getByTestId("flood-toggle").check();
  await expect(page.getByTestId("sample-badge")).toBeVisible();
  // react-leaflet's <GeoJSON> draws into Leaflet's overlay pane and never
  // appears in the DOM as a testid (the unit test mocks the component):
  // real proof of the overlay = real polygon paths on the map.
  await expect(page.locator(".leaflet-overlay-pane path").first()).toBeVisible();
});
