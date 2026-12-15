/**
 * Bundled fallback so a report can be created offline even if the API has
 * never been reached (spec section 8: API is NetworkOnly, never cached).
 * Must mirror backend/app/constants.py SEED_EVENT_*.
 */
export const FALLBACK_EVENT = {
  id: "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b",
  name: "SAMPLE DATA - Odisha Flood, Kharif 2026 (synthetic)",
  region: "Odisha",
  startsAt: "2026-09-01T00:00:00.000Z",
  isSynthetic: true,
};
