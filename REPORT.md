# Crop Damage Evidence Companion — Project Status Report

**Date:** 2026-12-10 · **Phase 1: COMPLETE (with audit fixes applied)** · **Prepared for team review**

This report is self-contained: it covers what is built, what was verified, every bug found
and fixed in the audit pass, what remains (phases 2–6), improvements we suggest, and the
product decisions we need the team to make before Phase 2 starts.

---

## 1. Executive summary (TL;DR)

We built and verified **Phase 1 (thin slice)** of an offline-first PWA (EN/HI/OR) that helps
farmers collect and keep crop-damage **evidence** — explicitly **not** an official claim
portal. A farmer can fill one form, attach one photo, work fully offline (everything is
queued in IndexedDB), then sync idempotently to a FastAPI + PostGIS backend, and see a
demo list containing **zero personal fields**.

- **Working today:** local Docker PostGIS + Alembic schema, idempotent report/photo APIs
  with token auth and strict conflict ordering, offline-first PWA with outbox sync,
  three-language UI with consent gate and "not an official report" disclaimer, demo
  banner, upload byte/pixel limits, deploy configs for Vercel + Render.
- **Quality:** 12 backend tests passing in 0.40 s; production build green; bundle
  113 kB gzip; service-worker precache 391 KiB; live-server smoke test passed
  (boot, CORS preflight with `X-Upload-Token`, 403 gate).
- **Audit pass found and fixed 13 bugs**, including one P0 that would have crashed the
  database migration on first run, and one that could permanently wedge queued photos.
- **Blocked decisions for the team (Section 7):** photo-retake semantics, deploy storage
  trade-off, 3-photo cap, gallery-photo timestamp semantics, one unsourced rule claim.
- **Not yet done:** phases 2–6 (reliability receipts, farmer UX polish, officer dashboard
  + privacy, trust signals + flood layer, demo mode + CI). Plan in Section 8.

---

## 2. What has been done (Phase 1 deliverables)

### 2.1 Backend — `backend/` (FastAPI · SQLAlchemy 2.0 · Alembic · Pillow)

| Artifact | What it does |
|---|---|
| `app/models.py` | `events`, `reports`, `photos` tables per the data model. Uppercase code enums stored as `VARCHAR+CHECK` (portable, readable), `trust_flags` is JSONB on Postgres / JSON on SQLite via `with_variant`. |
| `app/schemas.py` | `ReportCreate` = the **creation model** (intimation fields deliberately excluded so `payload_hash` can never change). UTC-normalising validators; district/crop/locale validated against code lists — never free text. |
| `app/hashing.py` | Canonical `payload_hash` (validated model → normalised numbers → sorted keys → fixed separators) and upload-token hashing (`sha256` + `hmac.compare_digest`). |
| `app/routers/reports.py` | `PUT /reports/{id}` (INSERT … ON CONFLICT DO NOTHING; 201/200/409/403/410 per the conflict order), `PUT /reports/{id}/photos/{photo_id}` (sha256 verify, decode check, byte + pixel limits, idempotent retries, storage key contains the sha256), `GET /reports/summary` (demo-only, no PII). |
| `app/routers/health.py`, `events.py` | Health with real DB check; active events + flood GeoJSON stub with `is_synthetic: true`. |
| `app/db.py` | `insert_ignore()` helper: dialect-aware `ON CONFLICT (id) DO NOTHING` (Postgres for prod, SQLite for tests). |
| `app/storage.py` | Tiny storage interface + local-disk driver (path-traversal guarded, atomic writes). Supabase-bucket driver drops in at Phase 4. |
| `alembic/` | Initial migration (PostGIS extension, 3 tables, seeded SAMPLE Odisha event) + `include_object` hook that protects `spatial_ref_sys`/tiger/topology tables from autogenerate. |
| `tests/` | 12 tests (inventory in Appendix A). |

### 2.2 Frontend — `frontend/` (React 19 · TS · Vite 8 · Tailwind 4 · Dexie · vite-plugin-pwa)

| Artifact | What it does |
|---|---|
| `src/db.ts` | Dexie schema: `drafts`, `photos` (blobs), `outbox`, `meta`. `navigator.storage.persist()` requested. Local copies never deleted before a receipt (receipts land in Phase 2). |
| `src/lib/sync.ts` | Outbox runner: **create → photos per report**, Web Locks with in-memory fallback, exponential backoff + jitter, parked ops for 403/409/422, terminal 410 deletes the local copy. Triggers: open, `online`, 60 s timer, "Sync now". |
| `src/lib/image.ts`, `crypto.ts`, `api.ts` | Canvas compression to ~300 kB, `crypto.subtle` SHA-256, 256-bit device-generated upload tokens (sent in `X-Upload-Token`, never a URL). |
| `src/i18n/` | EN/HI/OR JSON catalogs. **All HI/OR strings carry `__meta__: NEEDS NATIVE SPEAKER REVIEW`.** Disclaimer ("not an official report", "syncing is not reporting", `tel:14447`) in all three languages. |
| `src/components/` | Form (district picker, tenancy, claim type, consent gate, separate camera/file buttons so `capture_source` is honest), review/freeze screen, demo list (non-personal fields), demo banner, status pill ("Ready for offline use", online/offline, pending count, Sync now). |
| `vite.config.ts` | Workbox precache of app shell; **`NetworkOnly` for `/api/*` and `*.supabase.*`** so private data never enters Cache Storage; bundled fallback event so reports can be created with zero network. |
| `public/` | PWA manifest + icons (AI-generated placeholder source kept in `design-assets/`). |

### 2.3 Ops — root

`docker-compose.yml` (PostGIS 16, host port 5433) · `Makefile` (db-up/migrate/api/web/test-api/build-web) · `deploy/render.yaml` (API blueprint with Supabase-pooler guidance) · `frontend/vercel.json` (SPA rewrite + security headers) · `README.md` (decision log, verified facts with sources, checklist, limitations).

### 2.4 Domain safety (never-cut requirements — all present)

✅ "Not an official report / syncing is not reporting" disclaimer in 3 languages ·
✅ `tel:14447` helpline button · 72-hour guidance text with `last_checked` framing ·
✅ "never tell a farmer they are covered" stance in copy ·
✅ consent notice + `consent_at`/`consent_version` inside the immutable payload ·
✅ demo banner against real details ·
✅ upload size limit + image decode/pixel checks from day one ·
✅ nothing labeled "verified"/"fraud" anywhere.

---

## 3. Verification status (what actually ran)

| Check | Result |
|---|---|
| Backend unit/integration tests (SQLite) | **12 passed in 0.40 s** |
| Frontend production build (`tsc -b && vite build`) | **green**, PWA generated (13 precache entries) |
| Live-server smoke test (uvicorn) | boot ✅ · `/health` ✅ (returns `db:"error"` only because this sandbox has no Docker) · CORS preflight allows `X-Upload-Token` ✅ · missing token → 403 ✅ |
| Migration constructs (sa.Enum kwargs, JSONB variant, Alembic `execute` semantics) | verified by direct construction + source inspection (see BUG-1) |
| Measured bundle numbers | JS **113.16 kB gzip** (360.39 raw) · CSS 3.38 kB gzip · precache **390.81 KiB** |
| Trilingual UI, offline airplane test on real device, real PostGIS migration | **not run here** — first items on the team's verification checklist (README §Verification) |

---

## 4. Bug register — audit pass (2026-12-10)

All fixed unless noted. Severity: **P0** breaks core flow · **P1** data/500 risk ·
**P2** correctness/UX · **P3** polish.

| # | Sev | Where | Bug | Fix |
|---|---|---|---|---|
| BUG-1 | **P0** | `alembic/versions/20261210_0001…` | Seed insert called `op.execute(sa.text(…), params)` — Alembic's `execute()` takes `execution_options` as **keyword-only** 2nd arg (verified against installed Alembic 1.20.1 source). `alembic upgrade head` would die with `TypeError` after creating all tables. | Bind params through `op.get_bind().execute(text, params)`. |
| BUG-2 | **P1** | `routers/reports.py` photo PUT | Concurrent uploads of two photo ids for the same `kind` both pass the pre-check → one hits `UNIQUE(report_id,kind)` → unhandled `IntegrityError` → **HTTP 500 + orphaned storage file**. (Spec Phase 2 explicitly tests concurrent retries.) | `try/except IntegrityError` → rollback, delete the just-written file, return 409. |
| BUG-3 | **P1** | `routers/reports.py` report PUT | `event_id` never checked against `events` → FK violation → **HTTP 500** on create with a bogus event. | Validate first → 422. Regression test added. |
| BUG-4 | **P1** | `routers/reports.py` `_validate_image` | Decompression-bomb guard ran **after** full decode (PIL's default cap is ~178 MP) — a tiny crafted file could exhaust memory before the pixel check. | `Image.MAX_IMAGE_PIXELS = settings.max_image_pixels` (24 MP) set at import so PIL refuses during decode. |
| BUG-5 | **P2** | `routers/reports.py` photo PUT | Photo metadata accepted unvalidated (`location_lat=999` etc. stored fine). The `PhotoUploadMeta` schema existed but was **dead code** — never used. | Route now validates form fields through `PhotoUploadMeta` → 422 on bad ranges/enum codes. Test added. |
| BUG-6 | **P2** | `lib/sync.ts` `flush()` | Photo ops ran even when their report's **create** op had failed/network-backoffed → photo PUT for an unknown report → 404 → parked forever → report wedged even after the create eventually succeeded. | Per-report gate: photo ops only run when that report's create op is acknowledged. |
| BUG-7 | **P2** | `ReviewScreen` | Showed green **"Synced"** even when offline with everything still queued (and even printed "not yet received" under it — contradictory). | After send, counts remaining ops: green "Synced" only when zero remain; otherwise amber "Waiting to sync — not yet received by server". |
| BUG-8 | **P2** | `ReportForm` | `buildPayload()` dereferenced `event!` before the async event lookup resolved → crash on fast/offline submit attempts. | `validate()` guards `!event`; action buttons disabled until the event resolves (bundled fallback resolves this instantly anyway). |
| BUG-9 | **P2** | `ReportForm.persistDraft` | IndexedDB `QuotaExceededError` (common on low-end Android) surfaced as an **unhandled promise rejection**, silent data loss. | Caught and mapped to a localized "device out of storage" message (new i18n keys, HI/OR marked). |
| BUG-10 | **P2 (a11y)** | `ReportForm` | Labels not associated with inputs (`htmlFor`/`id` missing) — screen readers announced un-named fields. WCAG 4.1.2 failure. | `id`/`htmlFor` added to all 12 fields. |
| BUG-11 | **P3** | `ReportForm.onPhotoChosen` | Image-compression failure displayed "No photo yet" (wrong, misleading message). | New `photo.error` key in all 3 locales. |
| BUG-12 | **P3** | `lib/sync.ts` `markFullySynced` | Pending count excluded parked ops; a state-transition race could label an errored report "synced". | Strict rule: **all** ops acknowledged (`done === 1`) before "synced". |
| BUG-13 | **P3** | `schemas.py` | Unused `ReportUpsertResult` schema (dead code). | Removed. |
| IMP-1 | perf | `public/icons` | 3 unoptimized PNGs (350 KiB) dominated the service-worker precache (719.88 KiB). | Palette-quantized + optimized: icons now 19 KiB total; **precache 390.81 KiB (−46%)**. |

**Also verified clean** (audited, no change needed): conflict order 403→410→409 on every
write; canonical hash equality across timezone representations (test-proven); storage-key
path-traversal guard; constant-time token compare; `ON CONFLICT DO NOTHING` rowcount
semantics on both dialects; CORS allowlist; "no PII in summary" test.

### Known gaps we did **not** fix (documented, deliberate)

- **Migration has never run against real Postgres** (this build sandbox has no Docker).
  Construct-level risks were verified individually; `make migrate` is checklist item 2 on
  the first real run.
- iOS Safari quirks (camera `capture` behaviour, IndexedDB eviction) untested.
- `photos.captured_at` is left **null** for now — device time at selection is *not* capture
  time (spec 6.7), and we refuse to store misleading data. Decision needed (Section 7).
- No rate limiting yet (spec Phase 4/6 scope).

---

## 5. Requirement flags (spec issues raised before coding — working rule 8)

1. **Freeze contradiction:** *"editable until first upload attempt"* vs *"no new photos
   after submit"* imply different freeze points. Implemented: **payload** freezes at first
   upload attempt; **photo set** can grow until submit (Phase 2); an uploaded photo is
   immutable (200 same bytes / 409 different). → **Team decision D1.**
2. **"Local disk for development only" vs "Deploy at once":** Render free disks are
   ephemeral. Phase 1 deploys demo-grade with the disk driver; Supabase Storage driver is
   a drop-in at Phase 4. → **Team decision D2.**
3. **`photos.location?` has no type in the spec** → implemented as `location_lat/lon`
   floats + `gps_accuracy_m`; revisit `geography(Point,4326)` at the flood-signal phase.
4. **"Future `intimated_at`"** → checked against **server UTC at write time** with ±15 min
   clock-skew grace (strict "now" breaks skewed phones).
5. **Phase-1 "listed" vs officer-only `GET /reports`** → demo-only `GET /reports/summary`
   with zero PII, 404 when `DEMO_MODE=false`; officer route arrives at its spec path in
   Phase 4.

---

## 6. Improvements & suggestions (for discussion)

### Engineering quality
1. **CI now, not at Phase 6** (high value): a GitHub Actions workflow running `pytest` +
   `npm run build` + a **bundle-size budget check** on every push costs an hour and
   prevents regression. *(We can scaffold it at the start of Phase 2.)*
2. **Commit `package-lock.json`** and consider `pip-tools`/`uv lock` for fully reproducible
   installs (requirements.txt is already exactly pinned).
3. Add `.nvmrc` (Node 20.19+) and `.python-version` (3.13) so teammates' toolchains agree.
4. Structured logging + request IDs on the API before Phase 4 (helps the officer dashboard
   debugging; cheap to add early).
5. Vitest unit tests for `sync.ts` state machine (backoff, park, 410-drop) — the trickiest
   client code and currently only manually verified.

### Product
6. **Photo retake** (ties to D1): farmers *will* take blurry photos. Recommend a
   pre-submit "replace photo" (client-side delete + re-add works today; after upload we
   need a DELETE-photo endpoint limited to pre-submit state).
7. **Crop names in the local language** (currently codes like `PADDY` shown raw in lists).
8. Intimation reminder: a passive "72-hour clock" indicator from `damage_observed_at`
   (guidance only, labelled "Based on device clock") — high farmer value, low cost (Phase 3).
9. Ask a real farmer/helper to test the 3-language flow **before** Phase 3 is called done;
   machine Hindi/Odia is flagged everywhere for this reason.

### Security & privacy
10. Rate limiting (per-IP + per-token) on writes before any public traffic (Phase 4 at the
    latest; `slowapi` or reverse-proxy level).
11. Server-side EXIF strip **before** storage (privacy: GPS of a farmer's home) — or store
    EXIF separately and serve stripped derivatives.
12. A `PURGE_SECRET`-protected demo purge endpoint + (Phase 6) scheduled job; note the
    free-tier cron caveat in README. Test the purge's storage cleanup path too.
13. Subresource integrity / CSP tightening on Vercel once scripts stabilize.

### Accessibility & UX
14. Run an **axe-core** pass + real screen-reader spot check (labels now fixed; contrast,
    error-announcements (`aria-live`), and focus management on the review screen remain).
15. `aria-live` region for sync status changes; larger touch targets for field use
    (gloved hands, sunlight).
16. Locale-aware number/date formatting via `Intl` (list timestamps are currently
    `toLocaleString` with server-UTC values — label them clearly).

### Performance
17. Icons + precache already optimized (−46%). Next lever: route-level code splitting if
    the officer dashboard lands in the same bundle (keep the farmer bundle small).
18. Consider `Blob` storage limits on old Android: cap stored drafts count with a warning.

### Process
19. Keep the README decision log updated every phase — it is already serving as the
    interview-prep artifact.
20. Tag git at each phase boundary ("phase-1-done") so demo deployments can be pinned.

---

## 7. Decisions needed from the team (before Phase 2)

| # | Decision | Options | Recommendation |
|---|---|---|---|
| D1 | Photo retake semantics | (a) none — sent photos final · (b) replace before upload · (c) DELETE-photo endpoint pre-submit | **(c)** with clear review-screen warning |
| D2 | Deploy storage trade-off | (a) demo-grade ephemeral disk until Phase 4 (current) · (b) block deploy until Supabase Storage | **(a)** — deploying early finds integration bugs sooner; banner already warns users |
| D3 | Photo model cap | spec's `UNIQUE(report_id, kind)` ⇒ **max 3 photos** per report | Confirm with a farmer; if more needed, change to N-per-kind in Phase 2 while the schema is young |
| D4 | `captured_at` for gallery photos | (a) leave null until EXIF (current) · (b) store selection time labelled "recorded at upload" | **(a)** + label in Phase 5 trust UI |
| D5 | "33% crop loss → input subsidy" rule text | needs an official Odisha source before release | assign an owner to verify; keep `last_checked` discipline |
| D6 | Demo purge mechanism | GitHub Actions cron (free, 60-day-inactivity caveat) · Supabase pg_cron · paid Render cron | decide at Phase 6; spike pg_cron first (no moving parts) |

---

## 8. What is left to do — roadmap (phases 2–6)

Effort = senior-engineer days, approximate.

| Phase | Scope (spec sections) | Key items | Effort |
|---|---|---|---|
| **2 Reliability** | §4 submit/72h-state, §5 submit+intimation endpoints, §8 outbox hardening | `POST …/submit` with `photo_ids` (409 listing missing ids; repeat = same receipt), `PATCH …/intimation` (+ intimated_at validation), computed 72-hour states (never stored), per-photo resume, test matrix: duplicate/concurrent retry/403/409/lost response/missing photo/410-terminal, freeze UX completion | ~4–5 d |
| **3 Farmer experience** | §1 locales, §8 offline polish | Native-speaker review of HI/OR, subset Odia+Devanagari woff2 + precache, 72-hour guidance UI + helpline + intimation capture, consent v2 (versioned text), "Delete my data from this device" (+ server-delete offered **first**), Evidence Packet (print CSS, selected language + English, "Not yet received by server" until receipt) | ~5–6 d |
| **4 Officer + privacy** | §4 tombstone/audit, §5 officer API, §9 privacy | Officer auth (hashed password + short-lived JWT), `GET /reports` paginated + filters + detail + review status, map view (react-leaflet), tombstone delete (null PII **and** `payload_hash`, photo file cleanup + retry list, `REPORT_REDACTED` audit), audit hash chain under row locks (no PII in details), CSV export with injection guards, masked phones, Supabase Storage driver + signed URLs, rate limits + upload caps hardening | ~7–9 d |
| **5 Trust + flood** | §6, §7 | SHA-256 flow (done ✅) + dHash linear scan + side-by-side matches, time/GPS/cross-photo-distance flags (never auto-reject), EXIF DateTimeOriginal + GPS extraction before compression, capture-source honesty UI, flood layer (Sentinel-1 attempt time-boxed 2–3 h, else synthetic polygons + SAMPLE DATA badge), `ST_SimplifyPreserveTopology` (degrees!), `GiST` on `(geom::geography)` + `EXPLAIN` proof, `flood_signal` at submit (report's **own** event; never count OUTSIDE against a farmer) | ~6–8 d |
| **6 Demo + CI + polish** | §10, §11 | Demo mode (health pill, simulated offline, injected 503, duplicate-resend demo incl. mutated 409, sync log), Playwright offline→online test, GitHub Actions (pytest/vitest/build/bundle budget), airplane-mode testing on Android + iOS, demo purge job, README finalized with diagram + **measured numbers only** | ~4–5 d |

**Cut order if time runs short:** CSV export → audit chain → dHash → flood layer.
**Never cut:** offline reliability, idempotency, privacy + consent, the "not an official
report" warning. **Out of scope forever:** AI damage detection, SMS/WhatsApp, farmer
accounts, blockchain, direct government integration.

---

## 9. Spec compliance matrix (quick reference)

Legend: ✅ done · 🔶 partial / phase-1 scope · ⏳ planned (phase noted)

| Spec | Requirement | Status |
|---|---|---|
| §1 | Not-portal disclaimer in 3 languages | ✅ |
| §1 | Farmer PWA EN/HI/OR · officer dashboard EN | 🔶 PWA trilingual (unreviewed); officer dashboard ⏳ P4 |
| §2 | 72h / 14447 / never-say-covered / 33% self-estimate framing | ✅ copy; ⏳ 72h computation P2–3; 🔶 33% needs source |
| §3 | Full stack as specified | 🔶 all wired except react-leaflet/imagehash (P4/P5), Playwright/Vitest (P6) |
| §4 | Data model | ✅ events/reports/photos; ⏳ flood_* P5, audit_events P4 |
| §4 | Guardrails (autogenerate hook, audit no-PII, tombstone, no-resurrection, 72h states, drafts rule) | ✅ hook + 410-terminal client + drafts-not-listed; ⏳ tombstone P4, audit P4, 72h states P2 |
| §5 | API surface | ✅ events/health/PUT report/PUT photo; ⏳ submit+intimation P2, officer+CSV P4, DELETE P4 |
| §5 | Guardrails (token, conflict order, payload hash, freeze, photo retries, CSV injection) | ✅ token/conflict/hash/freeze/photo-retries; ⏳ CSV injection P4 |
| §6 | Trust signals | ✅ sha256 (+422 retry), capture_source recorded; ⏳ dHash/time/GPS/distance/EXIF P5 |
| §7 | Flood layer | ⏳ P5 (stub with source metadata shipped) |
| §8 | Offline behaviour | ✅ precache, NetworkOnly, IndexedDB, fallback event, outbox order, sync triggers, locks, backoff, 410-terminal, compression, persist(); ⏳ fonts P3, Evidence Packet P3, full quota/GPS UX P2–3 |
| §9 | Privacy/security/deploy | 🔶 CORS/token hashing/byte+pixel limits/consent/demo banner; ⏳ JWT P4, storage P4, wipe P3, purge P6, rate limits P4 |
| §10 | Demo mode | ⏳ P6 (banner + `?demo=1` ✅) |
| §11 | Phases each end running | ✅ Phase 1 ends running |
| §12 | Working rules | ✅ followed (incl. this report + rule-8 flags) |

---

## 10. Suggested agenda for the team discussion

1. Verify the app runs for you: README §Commands + §Verification (15 min hands-on).
2. Walk the bug register (Section 4) — especially BUG-1/BUG-6 (good war stories).
3. Make decisions **D1–D6** (Section 7).
4. Agree Phase 2 scope + the two open requirements (submit receipt wording, intimation
   validation grace).
5. Assign: native HI/OR reviewer · Odisha relief-guideline source (D5) · device-test owner.
6. Decide whether CI (Improvement #1) starts with Phase 2 (recommended).

---

## Appendix A — test inventory (backend, 12 tests)

1. `test_health_ok` — health + DB check
2. `test_events_active_has_seed_and_flood_stub`
3. `test_report_create_retry_and_conflict` — 201 → 200 → 200 (timezone-equivalent) → 409
4. `test_report_wrong_token_403`
5. `test_report_future_damage_time_rejected` — 422
6. `test_report_unknown_event_rejected` — 422 *(audit regression)*
7. `test_photo_upload_and_idempotent_retry` — 201 → 200 → 409 (mutated) → 409 (slot)
8. `test_photo_sha_mismatch_422`
9. `test_photo_bad_coordinates_422` *(audit regression)*
10. `test_photo_not_an_image_422`
11. `test_photo_upload_size_limit_413`
12. `test_summary_has_no_pii_fields`

## Appendix B — repo map

```
crop-evidence/
├── README.md · REPORT.md · Makefile · docker-compose.yml · .gitignore
├── backend/
│   ├── requirements.txt · alembic.ini
│   ├── alembic/{env.py (include_object hook), versions/20261210_0001…}
│   ├── app/{main,config,db,models,schemas,hashing,storage,constants}.py
│   ├── app/routers/{health,events,reports}.py
│   └── tests/{conftest.py,test_thin_slice.py}
├── frontend/
│   ├── package.json · vite.config.ts · tsconfig*.json · vercel.json
│   ├── public/{favicon.svg, icons/*} · design-assets/icon-source.png
│   └── src/
│       ├── {main,App,styles}.tsx? · db.ts
│       ├── lib/{api,crypto,image,sync,events,constants,i18n}.ts(x)
│       ├── i18n/{en,hi,or}.json   ← hi/or: NEEDS NATIVE SPEAKER REVIEW
│       ├── data/{districts,fallbackEvent}.ts
│       └── components/{DemoBanner,Disclaimer,StatusPill,ReportForm,ReviewScreen,ReportList}.tsx
└── deploy/render.yaml
```

## Appendix C — measured numbers (2026-12-10)

| Metric | Value |
|---|---|
| Main JS | 360.39 kB raw / 113.16 kB gzip |
| CSS | 12.33 kB raw / 3.38 kB gzip |
| SW precache | 13 entries / 390.81 KiB (after icon optimization) |
| Backend tests | 12 / 0.40 s |
| Photo target | ~300 kB JPEG client-side |

---

# Phase 2 addendum — PostGIS Gate, Sync Reliability, Receipts & CI (2026-12-10)

## Status: BUILT AND VERIFIED (all checks below green)

| Area | Result |
|---|---|
| Gate 0 (real PostGIS 3.5 / PG 17.6) | migrations up + `alembic check` clean + downgrade/upgrade round trip; seed row created; 12/12 legacy tests |
| Backend Phase 2 | 23/23 tests on SQLite **and** real PostGIS (submit, receipts, immutability, intimation, summary, 72h window, concurrency) |
| Frontend Phase 2 | 17/17 Vitest (fake-indexeddb) + clean build |
| Budgets | main JS **111.81 kB gzip** (< 150 kB), Workbox precache **417.58 KiB** (< 500 KiB) |
| CI | `.github/workflows/ci.yml` — backend vs PG service container + SQLite, frontend tests + build + budgets |

## New bugs found & fixed in Phase 2

| # | Sev | Symptom | Root cause | Fix |
|---|---|---|---|---|
| BUG-14 | P2 | `alembic check` flagged drift after 0002 | `__table_args__` missing the legacy `review_status`/`deleted_at` indexes | declare all indexes in the model; check now clean |
| BUG-15 | P0 | every report create **500 on real Postgres** (SQLite passed) | psycopg3 reports `rowcount == -1` for `INSERT … ON CONFLICT DO NOTHING`; branch rolled the session back, discarding the insert | insert → commit → read-back verify (`db.insert_ignore`, documented) |
| BUG-16 | P1 | repeat submit returned a different receipt; intimation 500 on SQLite | SQLite hands back **naive** datetimes for tz-aware columns → serialised `…Z` vs `…`, and naive/aware `<` raised | `domain.to_utc` normalisation + UTC-aware validators at the schema boundary |

## Design decisions (Phase 2, in addition to D1–D4)

- **Receipts**: `ReceiptOut` is identity-immutable (`report_id`, `submitted_at`, `received_at`, `photo_count`); `window_72h_status` is **recomputed live** per request (PATCH intimation can change it). Datetimes normalised UTC so a lost-response retry returns a byte-identical receipt.
- **Strict conflict order** on photo writes and submit: exists(404) → token(403) → deleted(410) → body(422) → mutation. Same-sha retry is valid **before and after** submit (200).
- **Submit set semantics**: `MISSING_PHOTOS` (named ids) vs `PHOTO_SET_MISMATCH` (extra ids) vs `SUBMIT_CONFLICT` (frozen set differs); repeat with the frozen set → 200 identical receipt. No DELETE endpoint anywhere (D1).
- **72h window** (`domain.compute_72h_status`): UNINSURED_RELIEF→NOT_APPLICABLE; intimated ≤ damage+72h→REPORTED_IN_TIME; else REPORTED_LATE; no intimation: STILL_OPEN→PASSED. Pure function, injected clock, mirrored client-side (`window72h.ts`, labelled "Based on device clock" in the UI).
- **Summary endpoint**: submitted-only, deleted excluded, zero PII, +`photo_count` +`window_72h_status`; demo-mode guard.
- **Sync chain** (frontend): create → photos → submit → intimation, per report; 409 MISSING_PHOTOS re-queues missing photos (not parked); 422 `SHA256_MISMATCH` retried ≤3 with bounded backoff (60 s + jitter); other 4xx park with a user-visible error; 410 deletes draft + blobs + ops with a clear message; photo blobs are **never dropped before a submit receipt**; Web Locks + in-memory fallback.

## Tooling incidents (not app bugs)

- npm 10.8.2 arborist crash (`edgesOut`) walking vitest's optional `@vitest/browser-*` peers → `frontend/.npmrc` `legacy-peer-deps=true`.
- vitest 5 error reporter uses `Map.groupBy` (Node ≥21) → `.nvmrc` bumped **20.19 → 22** (LTS). `engines` unchanged.

## Measured numbers (final)

- Backend: 23 tests, ~1.3 s SQLite / ~2.7 s PostGIS.
- Frontend: 17 tests (~1 s); main JS 111.81 kB gzip; precache 417.58 KiB (13 files).

---

# Phase 3 addendum — i18n, 72-hour Guidance, Consent v2, Device Wipe, Evidence Packet (2026-12-16)

## Cumulative status (Phases 1–3, all green)

Phase 2 (full detail above) delivered Gate 0 on real PostGIS, 23/23 backend tests on
both dialects, sync reliability (per-photo resume, Web Locks, backoff matrix,
403/409/410 tests, 3-photo freeze at Confirm & Send, intimation recorder) and CI.
Two production bugs found there remain the most important reliability fixes:

- **BUG-15** — psycopg3 reports `rowcount == -1` for `INSERT … ON CONFLICT DO NOTHING`;
  the branch rolled the session back and discarded the commit, so every report create
  500'd on real Postgres while SQLite passed. Fixed: insert → commit → read-back verify
  (`db.insert_ignore`).
- **BUG-16** — SQLite hands back naive datetimes for tz-aware columns → receipts
  serialised `…Z` vs `…` (breaking byte-identical retries) and naive/aware comparisons
  500'd. Fixed: `domain.to_utc` normalisation at the schema boundary.

Phase 3 adds the farmer-facing layer on top of that foundation.

## Phase 3 deliverables

| Area | Delivered |
|---|---|
| i18n | `en` / `hi` / `or` catalogs — **183 keys each, parity verified** — locale provider + switcher; every district/crop/claim/tenure/photo-kind/72h status renders through `lib/labels.ts` (`catalog.test.ts` fails on key drift or raw enum codes); hi/or carry in-catalog `__meta__.status = NEEDS NATIVE SPEAKER REVIEW`, `last_checked: 2026-12-16` |
| D5 policy copy | All three catalogs carry the verified sources: PIB PRID 2191224 (Kharif 2026 paddy inundation restored as localised-calamity cover; 72h intimation via Crop Insurance App / portal / helpline 14447 / insurer / bank), SRC guideline `srcodisha.nic.in/guideline/3654.pdf` (33% threshold, joint field survey), farmer-entered % = self-report only; never promises coverage, no rupee-per-hectare |
| 72-hour guidance | `GuidancePanel` — all five window states, tap-to-call `tel:14447`, official-source `<details>`, "Based on device clock" label whenever no server receipt exists |
| Consent v2 | Scrollable full notice + checkbox gate before the Review Screen can open; `CONSENT_VERSION = "2026-12-16.2"` + `consent_at` recorded in the immutable creation payload |
| Evidence Packet | `/packet/:id` route — zero router dependencies (`location.pathname` + `popstate`; push helper updates React state directly since `pushState` fires no event); honest **"Not yet received by server"** banner with local summary + photo SHA-256s until a receipt exists, else receipt fields (`report_id`, `submitted_at` labelled server-UTC, `received_at`, `window_72h_status`), intimation docket, per-photo kind/source/SHA-256/thumbnail; bilingual labels (locale + English gloss) and chrome-hiding `@media print` |
| Device wipe | `wipeLocalData()` clears the 4 Dexie tables + `localStorage` + non-app-shell caches; Workbox precache preserved by **prefix** (`startsWith("workbox-precache")`); confirmation modal with live `detectUnsynced()` counts; copy states the honest post-wipe truth — server reports stay on the server for review, but with no login accounts the phone's report IDs/upload tokens are erased, so **wiped reports cannot be re-downloaded to this device**; print/save the Evidence Packet first |
| A11y / field UX | StatusPill `role="status"` + `aria-live="polite"` (Queued / Syncing / Synced / Action needed); focus moved into ReviewScreen and EvidencePacket headings (`tabIndex={-1}`); `:focus-visible` rings; ≥44 px primary controls |
| Fonts | `scripts/subset-fonts.sh` → 4 subset `woff2` (Noto Sans Devanagari + Noto Sans Oriya × 400/700, 173 codepoints each, pyftsubset `--layout-features='*' --flavor=woff2`): catalog glyphs ∪ ASCII ∪ punctuation ∪ danda U+0964/0965 ∪ ZWJ/ZWNJ ∪ Devanagari digits ∪ Odia digits ∪ ₹ U+20B9 (native digits can be emitted offline by `Intl.NumberFormat('hi-IN'/'or-IN')`); per-script `unicode-range` + `font-display: swap` |

## Verification (2026-12-16, exact commands in §3-style)

| Check | Result |
|---|---|
| Backend pytest, SQLite (`TEST_DATABASE_URL` unset) | **23/23** |
| Backend pytest, real PostGIS (`DATABASE_URL` :5433, `TEST_DATABASE_URL` set) | **23/23** |
| Frontend Vitest (`npm test`) | **40/40** — 17 pre-existing + 23 new (GuidancePanel 9, EvidencePacket 3, wipe 4, catalog 7) |
| `tsc --noEmit` + `npm run build` | clean |
| `node scripts/check-budgets.mjs` | **BUDGET OK** — main JS **119.49 kB gzip** (≤150), precache **614.26 KiB** |

## Phase 3 budget decision (D7)

Measured precache with the 4 subset fonts: **417.58 KiB → 614.26 KiB** (13 → 17 files;
+196.68 KiB ≈ 153 KiB fonts + ~44 KiB catalogs/new components) — over the old 500 KiB
cap, so `check-budgets.mjs` was raised **500 → 650 KiB** (~36 KiB headroom). Main JS
budget unchanged (150 kB gzip; 119.49 measured). Documented in DECISIONS_AND_HISTORY.md (D7) and README.

## Notes

- `frontend/vitest.config.ts` include widened `src/**/*.test.ts` →
  `src/**/*.test.{ts,tsx}` so the two component tests are collected; they opt into
  jsdom per-file via `// @vitest-environment jsdom` (node tests stay fast).
  This is the one config change — flagged here per instructions.
- Local runs used Node **22.24.0** (jsdom 31 requires ≥22.22.2; undici 8 needs
  `createZstdDecompress`); `.nvmrc` "22" resolves to the same line on CI.
- `backend/`, `vite.config.ts`, `db.ts`, `sync.ts`, `window72h.ts`, `api.ts` untouched.

## Post-confirmation fix (2026-12-16, before interview questions)

- **Wipe copy corrected in all 3 catalogs** (`wipe.server_note`): the old text (and this
  report) implied server reports would come back after a wipe. Truth: the app has no
  login accounts, and wiping erases the phone's report UUIDs + upload tokens, so synced
  reports **cannot be re-downloaded to this device** — they stay safely on the server for
  review, and the copy now recommends printing/saving each Evidence Packet first.
  hi/or remain `NEEDS NATIVE SPEAKER REVIEW` (183/183 parity re-verified).
- **ci.yml confirmed on Node 22** (`node-version-file: .nvmrc` → `22`, satisfies jsdom 31
  ≥22.22.2); stale budget step label updated 500 → 650 KiB.
- Re-run: `npm test` **40/40**, build + `check-budgets.mjs` → **BUDGET OK**
  (main JS **119.81 kB gzip** ≤150, precache **615.49 KiB** ≤650 — +1.2 KiB from the
  longer copy). `delta-phase3.zip` refreshed (35 files, now incl. ci.yml).

---

# Phase 4 addendum — Officer Console, Privacy, Tombstone & Audit Chain (4A + 4B)

**Date:** 2026-12-17 · **Status:** 4A BUILT, VERIFIED **and user-confirmed** (incl. a
4-item post-review fix round). 4B BUILT AND VERIFIED — awaiting user confirmation.
**Deliverables:** `delta-phase4a.zip` (29 files / 54,678 B, vs `origin/main` 9ea44bf) +
`delta-phase4b.zip` (Phase-4B-only files, vs the local 4A commit `d4d4ef3`), each with a
build report + apply manifest in the workspace.

## What Phase 4 delivered

### 4A — reads, auth, audit foundation
- **Auth:** `POST /auth/login` (OFFICER, bcrypt env creds, dummy-bcrypt timing
  equaliser) + `POST /auth/demo-login` (DEMO_OFFICER, **404 when DEMO_MODE off**);
  PyJWT HS256, 60-min `{sub,role,iat,exp}`; zero frontend secrets.
- **`GET /reports`** — pagination + district/crop/claim/status filters +
  `include_incomplete` toggle; default = submitted-only, tombstones always excluded;
  masked phones (server-side), computed `window_72h_status` from **current UTC**;
  `map_lat/map_lon` per row (photo GPS).
- **`GET /reports/{id}`** — full record with role-based masking (OFFICER detail
  unmasked; DEMO non-seed masks name/phone + insurance/docket; seed rows full),
  signed photo URLs (local HMAC `?exp=&sig=` 300 s, or Supabase `expiresIn` sign —
  **never a public URL**, missing `signedURL` → `StorageError` → 502).
- **`PATCH /reports/{id}/status`** + audit hooks on create/submit/intimation/status.
- **Audit hash chain** (`audit_events`): `seq` under parent-row `FOR UPDATE` lock,
  `UNIQUE(report_id, seq)`, GENESIS first, SHA-256 links, `verify_audit_chain`
  replaying `ORDER BY seq ASC`, **zero PII in details** (grep-tested).
- **Rate limiting** (sliding window; auth 10/min, writes 120/min; off in tests) +
  **`X-Request-ID`** echo on every response; migration `0003` (audit + cleanup queue).
- **Frontend `/officer`**: lazy route (exact path), login gate, English-only
  dashboard (filters, pagination, 72h column, EN/HI/OR locale badges), detail with
  signed thumbnails + status control; officer + leaflet chunks **out of the farmer
  bundle and the precache** (`globIgnores`).

### 4B — writes, export, timeline, map (this checkpoint)
- **`DELETE /api/v1/reports/{id}`** (tombstone): farmer `X-Upload-Token` **or** OFFICER
  JWT — a present-but-invalid `Authorization` answers **401 with NO fallback** to the
  upload token; DEMO → 403; unknown → 404; repeat → 410; no credentials → 403.
  One transaction under the row lock: `deleted_at=utcnow()`, null `farmer_name/phone/
  village/survey_number/insurance_application_no/docket_number/payload_hash`
  (**`upload_token_hash` survives** so farmer retries authenticate → 410), photo rows
  deleted, `REPORT_REDACTED` appended, commit. Storage files deleted **after** commit;
  failures → `storage_cleanup_queue` + **explicit `db.commit()`**; `retry_storage_cleanup`
  unit-tested (cron consumer = Phase 6). Migration **`0004`** drops NOT NULL on the four
  columns the plan wrongly assumed nullable (verified on PG: those 4 = NULLable,
  `upload_token_hash` still NOT NULL).
- **Anti-resurrection verified for every write:** PUT report / PUT photo / submit /
  PATCH intimation / PATCH status / repeat DELETE → **410 after auth** (invalid auth
  still 401/403); detail → 410; list excludes tombstones even with
  `include_incomplete=true`.
- **`GET /reports/export.csv`** — registered **above** `{id}` (UUID would otherwise
  swallow it as 422), OFFICER-only (demo 403, bad JWT 401), same filters as the list,
  full PII, and every cell passes the pre-quoting sanitizer (leading `= + - @ TAB CR`,
  incl. after whitespace → `'` prefix) **before** `csv.writer`.
- **Detail now ships `audit_events` (last 50, chronological) + `audit_chain_valid`**;
  `OfficerDetail.tsx` renders the timeline (seq, English action/actor labels, UTC time,
  short hash) + green/red chain-integrity badge; **Delete + Export buttons are hidden
  for `DEMO_OFFICER`** (role read from the JWT payload, fails closed).
- **Lazy Leaflet map:** `OfficerMap.tsx` (react-leaflet 5 + leaflet 1.9.4, `CircleMarker`
  — no default icon assets), photo GPS else district centroid (new
  `data/districtCentroids.ts`, popup labels the source), first 100 rows; `React.lazy` +
  `Suspense` **inside `OfficerShell`** behind Table | Map tabs; Workbox `NetworkOnly`
  for `tile.openstreetmap.org`. Verified: **`grep -cE "Officer|leaflet" dist/sw.js` = 0**.

## Verification (2026-12-17, final run)

| Check | Result |
|---|---|
| Backend SQLite | **76 passed** (23 baseline + 34 4A + 19 4B) |
| Backend PostGIS + `alembic check` | **76 passed**; up→down→up of `0004` clean; "No new upgrade operations detected" |
| `tsc --noEmit` | clean |
| Vitest | **57 passed** (9 files: 40 baseline + 10 4A + 7 4B detail + 2 4B dashboard + …) |
| Budgets | **BUDGET OK** — main JS **120.77 kB gzip** (≤150), precache **621.12 KiB** (≤650, 17 files) |
| Officer/map out of SW | `grep -cE "Officer\|leaflet" dist/sw.js` → **0** (OfficerShell 5.96 kB gz, OfficerMap 45.85 kB gz + 6.36 kB css — all lazy) |

## Bugs & incidents found in Phase 4 (and fixed)

1. **Plan assumption wrong: `payload_hash/farmer_name/phone/village` were NOT NULL**
   (0001) — tombstone would 500 on Postgres. Fixed via migration `0004`; plan's
   "reports is untouched" claim corrected.
2. **Supabase sign body was snake_case** (`expires_in`) — API wants camelCase
   `expiresIn`; also added the never-public `StorageError` guard + 502 handler
   (found during the user's 4-item 4A review).
3. **Report doc typos** in the 4A build report ("using received_at", "5-state enum",
   wrong queue columns) — corrected against the code during the same review.
4. **`OfficerMap` JSDoc contained `**/`** which closed the block comment early (tsc
   TS1161 cascade) — comment rephrased.
5. **`vi.fn(() => null)` literal typing** rejected `mockReturnValue("OFFICER")` —
   annotated `string | null`.
6. (4A round) zombie pytest holding `idle in transaction` blocked every PG TRUNCATE —
   tests now close sessions before the next test; `verify_audit_chain` runs on the
   same session.

## Design decisions

Recorded as **D8–D16 in `DECISIONS_AND_HISTORY.md`** (masking resolution, demo status
updates, `seq` ordering, auth-then-410 gate order, 0004, CSV pre-quoting, budget
isolation, post-commit storage deletes, Supabase sign contract).


---

# Phase 5 addendum — Trust Signals & Flood Layer (2026-12-18)

## What shipped

* **EXIF before canvas** — `frontend/src/lib/exif.ts` (dependency-free JPEG
  APP1/TIFF walker): `DateTimeOriginal` 0x9003 + `OffsetTimeOriginal` 0x9011
  (0x9010 fallback), GPS IFD DMS→decimal. `ReportForm.onPick` parses the RAW
  file **before** `compressImage`; values flow into the existing
  `PhotoRow.capturedAt/lat/lon` → `sync.ts` form fields (upload contract
  untouched). EXIF absent → fields stay undefined — the device clock is never
  used (D4). Privacy: canvas re-encode strips every APP1 segment
  (`hasApp1Segment` detector + skipIf browser test); coordinates live only in
  DB columns under server-side masking.
* **dHash duplicates** — `app/trust.py` pure Pillow (no `imagehash`/numpy —
  D19): 9×8 LANCZOS grayscale → 64 adjacent-bit compares → 16 hex, computed
  server-side at `PUT …/photos/{id}` into `photos.dhash` (migration `0005`,
  indexed; the never-used `phash` placeholder is dropped). Detail exposes
  matches with Hamming ≤ 6 against non-deleted photos of OTHER reports
  (top 5, signed thumbs, tombstones excluded); DEMO sees
  `report_id: null + masked: true`.
* **Advisory trust signals** — stored at upload (`time`: BEFORE/LATE within a
  15-min skew grace, MISSING informational; `district_far` >100 km from the
  claimed centroid; `outside_odisha`), computed at detail read (cross-photo
  Haversine > 2 km; duplicates). List rows carry `trust_flag_count`
  (countable flags only — EXIF_MISSING never counts). UI copy is explicitly
  non-punitive: advisory-only, no auto-reject, no score, every flag paired
  with legitimate reasons (EXIF stripping, travel, GPS drift, clock skew).
* **Flood layer** — `flood_zones` (event FK, name, source, is_sample,
  `geom` = PostGIS `geography(MULTIPOLYGON,4326)` / GeoJSON TEXT on SQLite,
  plain-column GiST index in model + migration). Five SAMPLE Odisha polygons
  (Mahanadi delta, Puri, Kendrapara-Jagatsinghpur, Balasore, Brahmani) —
  frozen in migration `0005` + idempotent runtime `ensure_sample_zones`
  (count-guarded; called from `/events/active` and the zones endpoint).
  **`flood_signal` at first submit**, strictly the report's own `event_id`:
  `NO_FLOOD_LAYER` (layer absence first) → `NO_GPS` → per-photo
  `ST_Intersects`/`ST_DWithin(…,500)` on geography → any-inside > any-near >
  outside. SQLite evaluates with pure-Python ray casting + local
  equirectangular distance — same fixtures, same signals, both dialects.
* **Officer UI** — `GET /api/v1/events/{id}/flood-zones` (`require_officer`,
  DEMO allowed; `ST_Multi(ST_SimplifyPreserveTopology(geom, 0.001))`,
  `is_sample` metadata + the never-counts-against note); `OfficerMap`
  toggleable translucent `<GeoJSON>` overlay + `SAMPLE DATA` badge + seed
  event fallback; `OfficerDetail` trust panel, flood row (OUTSIDE note),
  side-by-side duplicate cards; dashboard `⚑n` badge; **Phase-4B note #1
  fixed**: while the Map tab is open the dashboard fetches
  `page_size=100` with the current filters (table keeps its own 20/page).

## Index spike trail (user-authorized F1 → F2 → F3)

| Step | What ran | Verdict |
|---|---|---|
| **F1** | Expression index `… USING gist (geom::geography)` declared in the model | **Dead on arrival**: SQLite `create_all` rejects `::` (`unrecognized token`); geoalchemy2's default `Geometry` ALSO crashes plain SQLite (SpatiaLite `RecoverGeometryColumn` hooks) → solved with the `GeoMultiPolygon` TypeDecorator (TEXT on SQLite, real type on PG) |
| **F2** | Same expression index in migration `0005` only, raw `op.execute` DDL (with double parens — PG requires `((expr))`) | Applies and round-trips, **but `alembic check` fails**: `Detected removed index 'ix_flood_zones_geom_geography'` — models cannot portably declare expression indexes, so autogenerate always sees the DB index as "missing from the model" |
| **F3 (chosen)** | Column becomes `geography(MULTIPOLYGON,4326)`; **plain-column** GiST index declared in BOTH model and migration | **`alembic check` → "No new upgrade operations detected"**; identical `ST_DWithin`/`ST_Intersects` semantics (no cast needed — the column IS geography); spike recorded as D17 |

## EXPLAIN proof (real PostGIS 3.5 / PG 17 on :5433)

Methodology (fix P5-5.2): a handful of rows lets the planner prefer a
seq/btree scan — which proves nothing. The test seeds **2000 zones** (a
realistic Sentinel-1 tiling size), runs `ANALYZE`, and asserts the
production-shaped band query (event_id + `ST_DWithin` on geography) picks
the GiST index **without any `enable_seqscan` tricks**. Captured plan:

```
Index Scan using ix_flood_zones_geom_geography on flood_zones z  (cost=0.27..20.79 rows=1 width=37) (actual time=0.030..0.031 rows=1 loops=1)
  Index Cond: (geom && _st_expand('0101000020E61000009A999999997955406666666666E63340'::geography, '500'::double precision))
  Filter: (((event_id)::text = '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b'::text) AND st_dwithin(geom, '0101000020E61000009A999999997955406666666666E63340'::geography, '500'::double precision, true))
  Buffers: shared hit=3
Planning:
  Buffers: shared hit=44
Planning Time: 0.282 ms
Execution Time: 0.040 ms```

(`Index Scan using ix_flood_zones_geom_geography` + `geom && _st_expand(...)`
band condition; written to `/tmp/pg_explain_phase5.txt` by the test.)

## Verification (2026-12-18, final run)

| Check | Result |
|---|---|
| Backend SQLite | **104 passed, 1 skipped** (76 baseline + 28 phase 5; EXPLAIN is PG-only) |
| Backend PostGIS | **105 passed** (same suite + EXPLAIN proof) |
| Migration `0005` | upgrade → downgrade → upgrade round-trip clean; `alembic check` → **"No new upgrade operations detected"** |
| Schema verified (psql) | `photos.dhash` present, `phash` gone, `flood_zones.geom` = geography, `ix_flood_zones_geom_geography` = `USING gist (geom)`, 5 SAMPLE rows seeded |
| `tsc --noEmit` | clean |
| Vitest | **77 passed, 1 skipped** (11 files; +20 phase 5; skip = canvas-strip test, jsdom has no canvas) |
| Budgets | **BUDGET OK** — main JS **121.83 kB gzip** (+1.06 kB), precache **624.86 KiB** (+3.74 KiB, 17 files) |
| Officer/map out of SW | `grep -cE "Officer\|leaflet" dist/sw.js` → **0** |

## Bugs & incidents found in Phase 5 (and fixed)

1. **geoalchemy2 vs plain SQLite**: global `Table after_create` hooks call
   SpatiaLite's `RecoverGeometryColumn` for any `Geometry` column →
   `create_all` crashes in tests. Fix: `GeoMultiPolygon` TypeDecorator
   (hooks skip it via `load_dialect_impl`).
2. **Expression-index DDL**: `op.create_index` quotes `sa.text(...)` as an
   identifier (`"geom::geography"` → syntax error); raw DDL then needs
   **double** parens (`((geom::geography))`); and even a correct F2 index
   fails `alembic check` → F3 (above).
3. **SQL_ASCII cluster** (sandbox initdb without `-E UTF8`) made psycopg
   return `version()` as **bytes** → SQLAlchemy `re.match(str, bytes)`
   TypeError on every PG connect. Fix: re-initdb `-E UTF8`.
4. **`ST_SimplifyPreserveTopology` collapsed a single-part MULTIPOLYGON to
   POLYGON** on the read path → wrapped in `ST_Multi(...)` so the GeoJSON
   type is stable.
5. **EXIF parser off-by-6**: the `Exif  ` signature was checked at the
   TIFF offset instead of the APP1 payload start → every parse returned
   null; caught by the first fixture test.
6. **dHash test premise wrong**: solid-colour JPEGs all hash to `0000…`
   (no gradient to compare) — "different solids" matched each other; tests
   now use structured grayscale ramps (a real finding: flat images are
   mutual near-duplicates by construction).
7. **`ST_GeomFromGeoJSON(:g)::geography))`** — one stray paren from a
   scripted replace → syntax error on every PG insert (caught by the first
   PG run of the new suite).
8. **EXPLAIN planner trap (user fix P5-5.2)**: with 5 rows the planner
   chose the `event_id` btree even with `enable_seqscan=off` — fixed by
   seeding 2000 zones + ANALYZE so GiST wins naturally.
9. **Pillow `Image.getdata` deprecation** → `tobytes()` (byte-identical for
   mode `L`).
10. **Test-isolation**: `flood_zones` added to the PG `TRUNCATE` list in
    `conftest._clean_tables` (fix P5-5.4).

## Design decisions

Recorded as **D17–D24 in `DECISIONS_AND_HISTORY.md`** (index spike outcome,
TypeDecorator, Pillow-only dHash + phash drop, EXIF timezone policy, trust
computation split + badge definition, flood precedence + first-submit-only +
runtime seed, zones endpoint auth, EXPLAIN methodology).

---

# Phase 6 addendum (2026-12-18)

## Verification (all gates green)

| Gate | Result |
|---|---|
| Pytest vs SQLite | **116 passed, 1 skipped** (PG-only EXPLAIN) |
| Pytest vs real PostGIS (PG 17 + PostGIS 3.5) | **117 passed** |
| `alembic upgrade head` + `alembic check` (fresh PG DB, round-trip incl. downgrade→upgrade) | clean — "No new upgrade operations detected" |
| `alembic upgrade head` on SQLite (new in Phase 6, D28) | full migration chain + round-trip green |
| `tsc --noEmit` | clean |
| Vitest | **93 passed, 1 skipped** (14 files) |
| `npm run build` + `check-budgets.mjs` | **122.59 kB gzip** main (≤150) · **628.60 KiB** precache (≤650) |
| `grep -cE "Officer\|leaflet\|Demo" dist/sw.js` | **0** |
| Playwright E2E (chromium, `vite preview` + FastAPI on fresh SQLite) | **3 passed** |
| `verify-deploy.sh` vs local preview+API | `EXPECT_DEMO=true` **10/10 PASS** · `EXPECT_DEMO=false` **7/7 PASS** |

## E2E proof of the APP1 strip (byte level)

The offline-sync spec drives the real product path, not a shortcut:

1. SW active → offline → **reload** (shell + precached fonts must still work);
2. fill the form offline, attach the programmatic EXIF JPEG
   (`DateTimeOriginal 2026:02:01 10:00:00 +05:30`, GPS 19°48′36″N 85°49′48″E),
   Confirm & Send while offline → packet honestly reports **“Not yet
   received by server”**;
3. reconnect → the D27 wake layer flushes the outbox immediately (backoff
   bypassed) → green receipt, packet id/sha match;
4. **DB proof:** `photos.captured_at = 2026-02-01 04:30:00` (UTC),   `location_lat/lon ≈ 19.81 / 85.83` — read straight from `/tmp/crop-e2e.db`;
5. **byte proof:** fetch the stored photo through its HMAC signed URL →
   starts with `FF D8` (SOI), **zero `FF E1` (APP1) segments**, no
   `DateTimeOriginal` string anywhere in the bytes. The canvas re-encode
   stripped every EXIF segment before upload; nothing EXIF-derived ever
   leaves the device except the derived fields above.

Officer smoke spec covers demo login → list (row matched by report-id
prefix) → detail trust panel (flags, disclaimer, badge) → map flood overlay
(polygons asserted as real Leaflet overlay-pane paths — react-leaflet's
`<GeoJSON>` never appears in the DOM, only in the unit-test mock).

## Incidents (Phase 6)

1. **`playwright.config.ts` syntax error** — hand-concatenated shell strings
   produced a stray quote. Fixed by building commands as
   `["bash -c '", …, "'"].join("")` with a quote-free `python -c` payload.
2. **Alembic on SQLite died at `CREATE EXTENSION postgis`** — migrations had
   never been run on SQLite (tests use `create_all`). D28: dialect guard in
   0001, `batch_alter_table` in 0002/0004, `Geography(...).with_variant(Text,
   "sqlite")` + PG-only seed guard in 0005. PG path re-verified byte-identical.
3. **Offline reload blank page** — the `?demo=1` toolbar chunk is excluded
   from the SW precache on purpose (`globIgnores`), so the lazy import
   failed offline and React unmounted. Fixed with `.catch()` fallbacks on
   both lazy chunks (D26).
4. **Wake-flake in Vitest** — boot-time `runSync()` collided with the
   `online` flush under the in-memory `if (running) return` guard and dropped
   it; replaced with a tail-promise serializer matching Web Locks semantics
   (D27).
5. **Seeding hit vite preview (405)** — the spec reused the page's baseURL
   (static server answers POST with 405); seeding now talks to FastAPI
   directly. Same class: officer detail lives at `GET /api/v1/reports/{id}`
   (no `/officer` segment — the routers share paths with complementary
   methods).
6. **EXIF GPS fixture off-by-one** — builder used tags 2/3/4/5 instead of
   the standard 1/2/3/4 the parser reads; `location_lat` came back NULL,
   caught by the DB assertion. Fixture fixed (and `num: 3` rationals).
7. **`/reports/summary` is demo-gated (404 outside demo)** — verify-deploy's
   unconditional check failed the non-demo mode; expectation is now
   mode-aware (200 vs 404), like demo-login itself.

## Design decisions

Recorded as **D25–D28 in `DECISIONS_AND_HISTORY.md`** (D6 closure:
pg_cron+pg_net primary / GH fallback / SQL-redaction rejected, age column =
`received_at`; demo activation = `?demo=1` alone + offline-degrading lazy
chunks; sync auto-wake with never-dropped reconnect flush; E2E on SQLite with
portable migrations).
