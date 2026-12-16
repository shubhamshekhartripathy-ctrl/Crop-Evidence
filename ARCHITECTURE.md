# ARCHITECTURE.md — Crop Damage Evidence Companion
> **HANDOVER DOCUMENT 2 of 6.** Technical architecture as actually implemented and tested
> (2026-12-10). Status labels: ✅ built+tested, 🟡 built/unverified, ⬜ planned.
> Cross-refs: `PROJECT_MASTER_CONTEXT.md` (scope), `IMPLEMENTATION_STATUS.md` (state),
> `DECISIONS_AND_HISTORY.md` (why), `SETUP_AND_EXECUTION.md` (commands).

---

## 1. Overall architecture

```
┌─────────────────────────────  Farmer device  ─────────────────────────────┐
│ React 19 PWA (Vite 8, Tailwind 4, vite-plugin-pwa/Workbox 7)             │
│  UI: ReportForm → ReviewScreen(freeze) → ReportList / StatusPill         │
│  Local store: IndexedDB (Dexie 4) — drafts · photos(blob+sha) · outbox   │
│  Sync engine (lib/sync.ts): strict chain create→photos→submit→intimation │
│  Web Locks + in-memory fallback; backoff 2ⁿ sec capped 60s + ≤500ms jitter│
└───────────────┬──────────────────────────────────────────────────────────┘
                │ HTTPS, JSON + multipart; X-Upload-Token header (never in URL)
┌───────────────▼──────────────────────────────────────────────────────────┐
│ FastAPI 0.162 (Python 3.13) — backend/                                   │
│  routers: health · events · reports (create/photo/submit/intimation/sum) │
│  services: storage.py (disk driver; Supabase driver slot at P4)          │
│  domain.py: pure 72h-window computation (never stored)                   │
│  hashing.py: canonical payload_hash; db.py: insert_ignore (dialect-safe) │
└───────────────┬──────────────────────────────────────────────────────────┘
                │ SQLAlchemy 2.0.59 + GeoAlchemy2 0.20 + Alembic 1.20
┌───────────────▼──────────────────────────────────────────────────────────┐
│ PostgreSQL 16/17 + PostGIS 3.x  (prod: Supabase pooler; dev: local)      │
│  events · reports (payload_hash, tombstone fields) · photos (UNIQUE kind)│
│  spatial_ref_sys present (PostGIS) but untouched by our migrations       │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Monorepo**: `backend/` (FastAPI), `frontend/` (React PWA), `scripts/` (budget gate,
  deploy smoke), `deploy/` (Render blueprint), root ops files (Makefile, docker-compose,
  CI workflow, .nvmrc, .python-version).
- **Local-first, receipt-anchored**: the device is the source of truth until a server
  receipt exists; the server is idempotent so retries are always safe.
- **Dual-database testing**: every backend test runs against fast SQLite **and** real
  PostGIS (`TEST_DATABASE_URL` switch). This caught a P0 dialect bug (BUG-15) — the
  policy is permanent.

---

## 2. Backend structure (`backend/`)

```
backend/
├── alembic.ini
├── alembic/
│   ├── env.py                      # DATABASE_URL env var wins over settings
│   └── versions/
│       ├── 20261210_0001_initial_core_tables.py   # events, reports, photos + seed event
│       └── 20261210_0002_phase2_reliability.py    # docket_number→String(64), ix_reports_submitted_at
├── app/
│   ├── main.py                     # FastAPI app factory, CORS, routers
│   ├── config.py                   # pydantic-settings (env-driven)
│   ├── constants.py                # enums (Tenure, ClaimType, PhotoKind, CaptureSource, ReviewStatus)
│   ├── db.py                       # engine/session; insert_ignore() — see BUG-15 caveat
│   ├── domain.py                   # compute_72h_status() + to_utc(); pure, injected clock
│   ├── hashing.py                  # canonical payload_hash (validated model → sorted JSON)
│   ├── models.py                   # SQLAlchemy models; __table_args__ MUST mirror migration indexes
│   ├── schemas.py                  # Pydantic v2 schemas incl. ReceiptOut/IntimationReceiptOut
│   ├── storage.py                  # storage interface + local-disk driver (Supabase slot at P4)
│   └── routers/
│       ├── health.py               # GET /api/v1/health
│       ├── events.py               # GET /api/v1/events/active (synthetic fallback event)
│       └── reports.py              # ALL report endpoints (largest module, Phase-2 rewritten)
└── tests/
    ├── conftest.py                 # dual-backend fixtures (SQLite file / real PG + TRUNCATE)
    ├── helpers.py                  # shared test helpers (tiny JPEG, request builders)
    ├── test_thin_slice.py          # Phase 1 matrix (12 tests)
    └── test_phase2.py              # Phase 2 matrix (11 tests incl. thread races)
```

### Database design (3 application tables + PostGIS internals)

**events** — `id (uuid str36 PK)`, `name`, `region`, `starts_at (timestamptz)`,
`is_active`. One seed row (`1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b`) is inserted by migration
0001 and left untouched by later migrations. Frontend falls back to a bundled synthetic
event (`fallbackEvent.ts`) marked "SAMPLE DATA" when the API is unreachable.

**reports** — client-generated `id` PK (no server sequence → idempotent create),
`upload_token_hash` (SHA-256 of the high-entropy upload token — raw token never stored),
`payload_hash` (SHA-256 of canonical validated payload — immutability guard, removed on
tombstone), `is_seed`, `event_id FK`, full PII/damage columns (`farmer_name`, `phone`,
`district`, `village`, `survey_number`, `tenure`, `crop_type`, `claim_type`,
`insurance_application_no`, `damage_observed_at`, `damaged_area_acres`,
`estimated_loss_pct`, `filed_by_helper`), intimation columns (`intimated_at`,
`docket_number String(64)` — NOT part of the creation payload), consent columns
(`submitted_locale`, `consent_at`, `consent_version`), lifecycle (`submitted_at`,
`received_at`, `deleted_at` — tombstone, Phase 4 will null PII+payload_hash),
`flood_signal` (null until Phase 5), `review_status`. Indexes:
`ix_reports_review_status`, `ix_reports_deleted_at`, `ix_reports_submitted_at`
(declared in **both** model `__table_args__` and migrations — `alembic check` enforces parity).

**photos** — client-generated `id` PK, `report_id FK`, `kind` (WIDE/CLOSEUP/LANDMARK),
`UNIQUE(report_id, kind)` (⇒ max 3 photos/report — decision D3), `storage_key`
(`reports/{report_id}/{photo_id}/{server_sha256}.ext` — contains photo_id AND sha per D2),
`location_lat/lon`, `gps_accuracy_m`, `captured_at` (**nullable, never fabricated** — D4),
`received_at`, `capture_source` (CAMERA_BUTTON/FILE_BUTTON/UNKNOWN),
`client_exif_captured_at` (nullable, populated at Phase 5), `client_sha256`,
`server_sha256`, `phash` (nullable, Phase 5), `trust_flags` (JSON/JSONB). Index
`ix_photos_report_id`.

Enums are `VARCHAR+CHECK` (`native_enum=False`) for SQLite portability; JSON columns use
`JSON().with_variant(JSONB, "postgresql")`. **PostGIS `spatial_ref_sys` must never be
modified by our migrations** (Gate 0 requirement — verified).

### API surface (✅ all built and tested)

| Method & path | Purpose | Key behaviours |
|---|---|---|
| `GET /api/v1/health` | liveness | used by Render health check + verify-deploy |
| `GET /api/v1/events/active` | active event for the form | synthetic fallback client-side |
| `PUT /api/v1/reports/{id}` | **idempotent create** (client UUID) | X-Upload-Token required; canonical `payload_hash`; same payload retry → 200; different payload same id → 409; deleted → 410; bogus event_id → 422 |
| `PUT /api/v1/reports/{id}/photos/{photo_id}` | photo upload (multipart: file, kind, client_sha256, capture_source, captured_at?, gps fields?) | strict check order **404 → 403 → 410 → 422 (meta) → 413 (size) → SHA mismatch 422 `code:"SHA256_MISMATCH"` → immutability** (same sha → 200 incl. post-submit retry; different sha or new photo post-submit → 409) → slot rule 409 → store → IntegrityError 409 + file cleanup |
| `POST /api/v1/reports/{id}/submit` | freeze & receipt | body `{photo_ids:[...]}` (min 1, no dups → 422); order: 404→403→410→**already submitted**: same set → **200 identical receipt**, different → 409 `SUBMIT_CONFLICT`; missing → 409 `MISSING_PHOTOS` + `missing_photo_ids`; extra → 409 `PHOTO_SET_MISMATCH` + `extra_photo_ids`; else sets `submitted_at` → 200 receipt |
| `PATCH /api/v1/reports/{id}/intimation` | record official intimation | body `{intimated_at, docket_number}`; `intimated_at` ≥ damage time and ≤ now+15min grace else 422; updates **only** intimated_at+docket (payload_hash untouched → create-retry still 200); returns IntimationReceiptOut with recomputed window status |
| `GET /api/v1/reports/summary` | demo listing | submitted-only, deleted excluded, **zero PII**, `photo_count` + `window_72h_status`; 404 when `DEMO_MODE=false` |

**Receipt shape** (`ReceiptOut`): `{report_id, submitted_at, received_at, photo_count,
window_72h_status}`. Identity fields immutable after submit; `window_72h_status` recomputed
live per request. Datetimes normalised UTC-aware at the schema boundary (BUG-16) so a
lost-response retry returns a **byte-identical** receipt. Error bodies carry a top-level
`"code"` key for client logic: `SHA256_MISMATCH`, `MISSING_PHOTOS`, `PHOTO_SET_MISMATCH`,
`SUBMIT_CONFLICT`, `REPORT_ALREADY_SUBMITTED`.

**72h window** (`domain.compute_72h_status`, pure, never stored): UNINSURED_RELIEF →
`NOT_APPLICABLE`; intimated ≤ damage+72h → `REPORTED_IN_TIME`; intimated later →
`REPORTED_LATE`; no intimation & now ≤ deadline → `STILL_OPEN`; else `PASSED`. Mirrored
client-side in `frontend/src/lib/window72h.ts` (device clock, UI labels it "Based on
device clock").

### Auth & authorization
- **Report writes**: `X-Upload-Token` header — high-entropy per-report secret, generated on
  device (`lib/crypto.ts`), transported only in headers, stored server-side as SHA-256 hash.
  No farmer accounts (out of scope forever). Conflict order guarantees existence leaks
  minimally: 404 before 403.
- **Officer JWT**: ⬜ PLANNED Phase 4 (hashed password + short-lived JWT). A frontend
  `OfficerList`/`auth` stub was discussed in Phase 1 planning but **was never created** —
  do not look for it.

### Background jobs / external services
- **None running server-side.** Sync is client-driven. Demo purge job: ⬜ PLANNED Phase 6
  (Render cron is not free; mechanism undecided — decision D6).
- Deploy targets: **Render** (backend blueprint `deploy/render.yaml`) + **Vercel Hobby**
  (frontend). Supabase (DB pooler now-ish at deploy, Storage driver at Phase 4).
  UptimeRobot for the Gate 0.3 smoke (`scripts/verify-deploy.sh`).

---

## 3. Frontend structure (`frontend/`)

```
frontend/
├── index.html · vite.config.ts (VitePWA generateSW, autoUpdate; dev proxy /api→:8000)
├── vitest.config.ts · vitest.setup.ts (fake-indexeddb/auto)   # Node env tests
├── .npmrc (legacy-peer-deps=true — npm 10 arborist crash workaround)
├── public/ (favicon.svg, icons 192/512/maskable-512 — PIL-generated)
├── design-assets/icon-source.png
└── src/
    ├── main.tsx · App.tsx (tabs Form/List; DemoBanner + Disclaimer always visible)
    ├── db.ts                       # Dexie schema v1: drafts, photos, outbox, meta
    ├── data/ (districts.ts — 30 Odisha districts + crop types; fallbackEvent.ts)
    ├── i18n/ (en.json, hi.json, or.json — HI/OR NEEDS NATIVE SPEAKER REVIEW)
    ├── lib/
    │   ├── api.ts                  # fetch wrappers incl. putSubmit, patchIntimation
    │   ├── sync.ts                 # outbox engine (Phase 2 hardened) — see below
    │   ├── sync.test.ts            # 9 tests (chain, resume, recovery, 410, locks, backoff)
    │   ├── window72h.ts (+ .test.ts, 7 tests)   # client mirror of domain.compute_72h_status
    │   ├── image.ts (compress ≤1600px JPEG ~0.82), crypto.ts (SHA-256, UUID, token)
    │   ├── events.ts (fetch active w/ bundled fallback), i18n.tsx (LocaleProvider)
    │   └── constants.ts (CONSENT_VERSION="2026-06-v1", API base, sizes)
    └── components/
        ├── ReportForm.tsx          # 3 photo slots (PhotoSlot), draft persistence, freeze guard
        ├── PhotoSlot.tsx           # per-slot camera/file buttons (capture_source honesty)
        ├── ReviewScreen.tsx        # D1 freeze gate: replace/remove until Confirm & Send;
        │                           #   receipt display + IntimationForm (docket + time)
        ├── ReportList.tsx, StatusPill.tsx (sync state + 410 notice), DemoBanner, Disclaimer
```

**Dexie schema (IndexedDB `crop-evidence`, v1)**
- `drafts: id, updatedAt, state` — DraftRow: payload, token, `frozen` (D1 freeze flag),
  state ∈ draft|queued|synced|error|gone, `receipt?`, `intimation?`.
- `photos: id, reportId, [reportId+kind], state` — PhotoRow: blob, clientSha256,
  captureSource, capturedAt?, exifCapturedAt?, gps fields, state.
- `outbox: ++seq, reportId, done, nextAttemptAt` — OutboxRow: type ∈ create|photo|submit|
  intimation, photoId?/photoIds?/intimation?, attempts, nextAttemptAt, lastStatus, lastError.
- `meta: key` — misc.

**Sync engine (`lib/sync.ts`) — the heart of Phase 2**
- Strict per-report chain enforced by readiness gates: photo ops wait for create; submit
  waits for ALL photo ops; intimation waits for create+photos+submit. (Prevents BUG-6-class
  races; re-queued ops get fresh seq numbers, so gates — not seq order — are authoritative.)
- Each flush does multi-pass per report (re-queries due ops each pass, max 6 passes) so
  `MISSING_PHOTOS` recovery completes within one sync call.
- 409 `MISSING_PHOTOS` on submit → re-mark missing photo ops pending (if blobs exist
  locally) and keep submit pending → automatic resubmit. Blob lost → park.
- 422 `SHA256_MISMATCH` → transient: retry with backoff, max 3 attempts total, then park.
  Every other 400/403/409/422 → park with `state:"error"` and user-visible detail.
- Network errors/429/5xx → exponential backoff `2^attempts` s capped 60 s + ≤500 ms jitter
  (`backoffDelayMs`, pure/testable).
- 410 Gone → terminal: delete draft + photo blobs + outbox ops; emit user-visible notice
  ("This report was deleted on the server…"). Never resurrects.
- Submit 200 → persist receipt to draft BEFORE anything becomes "synced"; blobs kept.
  "Synced" ⇔ receipt present AND zero pending ops.
- Double-flush guard: Web Locks (`navigator.locks`, typeof-guarded) with in-memory
  fallback; server idempotency is the real protection.
- `queueIntimation(reportId, intimatedAt, docketNumber)` — post-freeze, works offline.

---

## 4. Data flow (end to end)

1. **Capture**: PhotoSlot camera/file button → `image.ts` compress (≤1600px, ~82% JPEG) →
   `crypto.ts` sha256Hex → slot state; stable per-slot photo UUID assigned on first persist.
2. **Draft**: `persistDraft` writes DraftRow + PhotoRow(s) (WIDE required) — QuotaExceeded
   mapped to localized message (BUG-9). Draft stays editable (ids stable) pre-freeze.
3. **Review & freeze**: ReviewScreen shows payload + photo slots with retake/replace/remove.
   "Confirm & Send" (D1): sets `frozen: true`, enqueues outbox ops **create → photo(s) →
   submit(photo_ids exact set)**, calls `runSync()`.
4. **Sync**: PUT report (idempotent create) → PUT each photo (sha verified server-side,
   stored `reports/{rid}/{pid}/{sha}.ext`) → POST submit → server sets `submitted_at`,
   returns receipt → draft.state "synced", receipt + `window_72h_status` displayed.
5. **Intimation** (any time post-freeze): form queues PATCH intimation op → syncs after
   submit → window status recomputed live (device clock preview labelled as such).
6. **Summary** (demo): `/summary` lists submitted reports with photo_count + window status.

---

## 5. Important cross-cutting decisions (detail in DECISIONS_AND_HISTORY.md)

1. Client-generated UUIDs + `INSERT … ON CONFLICT DO NOTHING` + **insert→commit→read-back
   verify** (never branch on psycopg3 `rowcount` with ON CONFLICT — BUG-15).
2. `payload_hash` from the **validated Pydantic model** (canonical JSON) — semantic
   equality, timezone-insensitive; immutability enforcement; cleared on tombstone.
3. UTC normalisation at schema boundary (`to_utc`, ReceiptOut validators) — receipts are
   byte-stable across dialect round-trips (BUG-16).
4. Conflict order 404→403→410 everywhere (minimal existence leak).
5. `VARCHAR+CHECK` enums + JSONB variant — one test suite, two dialects.
6. Error `code` keys in JSON bodies drive client behaviour (no string matching).
7. Server idempotency > client sophistication: the retry logic is deliberately simple.
