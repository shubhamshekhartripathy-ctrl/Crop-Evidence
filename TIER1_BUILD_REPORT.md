# Tier 1 build report — unified with UI polish

Baseline: `origin/main` is still **`620a018`** ("Add Phase 6 demo and purge features").
`git fetch origin` this turn confirmed it. The polish commit is not on the remote.

This zip is **not** an overlay on `delta-ui-polish.zip`. Extracting both zips
onto the same tree would clobber shared files (`App.tsx`, `styles.css`,
`StatusPill.tsx`, the catalogs) and was the failure mode of the previous
package. Polish was applied first, then Tier 1 was built on that tree, and
the zip is the single delta against `620a018`. Do not also apply
`delta-ui-polish.zip`.

Preserved from polish: Windows italic fix (`styles.css` + `index.html`,
no bare `"Noto Sans"`, `font-synthesis: none`), button cursors, form
sections, desktop `.app-frame` card. `HowItWorks.tsx` is not in this zip.
Its three steps moved into `landingStrings.ts`, and `guide.*` was removed
from the precached catalogs.

## What shipped

- `/` is the lazy landing page (not precached). `/report` is the report
  shell and the PWA `start_url`. Packet back returns to `/report`.
  Unknown paths fall through to the landing page. If the landing chunk
  fails to load, an inline fallback button opens `/report`.
- Sticky `TopNav`: Home, Report Damage, Officer Console, language
  switcher (landing and report only), and a Demo Simulator link only when
  `VITE_DEMO_MODE=true` or `?demo=1`. `DemoBanner` is the amber warning
  strip only — its duplicate nav links are gone.
- Landing copy, including the old How-it-works steps and the four
  guarantees, lives in `landing/landingStrings.ts` (lazy chunk). Hindi and
  Odia drafts are marked NEEDS NATIVE SPEAKER REVIEW.
- Compact `/report` footer: one line, `tel:14447` via `disclaimer.helpline`
  plus `disclaimer.title`. No new paragraph in the precache.
- Share is a pure `shareText()` summary: report id, district, crop,
  damage-observed time, server-receipt status, 12-hex SHA-256 prefix per
  photo, 72-hour PMFBY reminder. It does not include phone, farmer name,
  village, survey number, GPS, upload token, a full hash, or a URL.
  **Share via WhatsApp** calls `navigator.share({ text })` and ignores
  `AbortError`; otherwise it opens `https://wa.me/?text=`. **Copy Receipt
  Summary** writes the same string and toasts success or failure.
- Offline + empty queue + no local drafts: `Offline · Ready to capture`.
  Online + the same empty condition: `Online · Ready for offline use`.
- Report list and officer table empty states are cards. The list card can
  switch back to the form. The officer card clears filters when any filter
  is set, and does not link into the farmer form.
- Desktop (fine pointer) opens a lazy webcam modal. Frames have no EXIF, so
  the report is honestly flagged `EXIF_MISSING`. Permission failure offers
  the existing file input. Tracks are stopped on close and on unmount.
  Phones keep the native capture input. File inputs have stable
  `data-testid`s (`photo-file-WIDE` and so on).
- Vercel rewrite is `/((?!api/).*)` → `/index.html`. Workbox
  `navigateFallbackDenylist` is `[/^\/api\//]`.
- `python -m app.seed_demo [--force]` inserts six idempotent `is_seed`
  reports (inside / near / outside flood, a `CAPTURED_BEFORE_DAMAGE`
  photo, and a non-low-entropy near-duplicate pair with Hamming ≤ 6),
  across en/hi/or and PENDING/REVIEWED/NEEDS_FOLLOWUP. Non-PENDING rows
  get a `STATUS_UPDATED` audit. `verify_audit_chain` passes on all six.
  No migration. Not called from startup or pytest fixtures. Refuses with
  exit code 2 when `DEMO_MODE` is off, unless `--force`.

## Schema deviations (verified, not guessed)

- `review_status` is PENDING / REVIEWED / NEEDS_FOLLOWUP. There is no
  SAMPLE value. The officer SAMPLE DATA badge is driven by `is_seed`.
- Consent columns are `consent_at` and `consent_version`. There is no
  `consent_accepted_at`.
- Capture source has no `SEEDED`. Seed photos use `UNKNOWN`.
- `REPORT_SUBMITTED` details are `{"photo_count": 1}`, matching
  `routers/reports.py`. The plan's "empty details" would make seeded
  chains disagree with a real submission. The count is not PII; tests
  assert phone and farmer name are absent from every audit details blob.

## Gates (combined tree)

| Gate | Result |
|---|---|
| pytest, SQLite | 120 passed, 1 skipped |
| pytest, PostGIS 17.11 `:5433` | 121 passed |
| `alembic check` | no new upgrade operations |
| `tsc --noEmit` | clean |
| vitest (Node 22) | **100 passed, 1 skipped** (was 93; +router, +shareText, +StatusPill, +WebcamModal) |
| `check-budgets.mjs` | main JS **125.15 kB** gzip / 150; precache **17 files, 644.66 KiB** / 650 |
| `grep -cE "Officer\|leaflet\|Demo\|Landing\|Webcam" dist/sw.js` | **0** |
| Playwright | **5 passed** (landing routing, landing-chunk fallback, officer smoke, offline packet proof, demo toolbar gate) |

Headroom is **5.34 KiB**. Do not add catalog paragraphs or another
precached component without re-measuring. Landing, webcam, officer, and
demo chunks are excluded.
