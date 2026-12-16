# IMPLEMENTATION_STATUS.md — Crop Damage Evidence Companion
> **HANDOVER DOCUMENT 3 of 6.** What is real, what is not, as of 2026-12-10.
> Verification in this session re-ran the full suites against the live workspace:
> backend **23/23** (SQLite 9.3s), backend **23/23** (real PostGIS 3.5/PG 17.6, 2.7s),
> frontend **17/17** (Vitest 5.1.2 + fake-indexeddb), `npm run build` clean,
> `node scripts/check-budgets.mjs` → **BUDGET OK**.

---

## 1. COMPLETED — built **and** verified by automated tests

### Phase 1 (thin slice)
- Monorepo: `backend/` FastAPI 0.162 + SQLAlchemy 2.0.59 + Alembic 1.20 + GeoAlchemy2
  0.20 + Pillow 13; `frontend/` React 19 + TS + Vite 8 + Tailwind 4 + Dexie 4 +
  vite-plugin-pwa 2; ops files (Makefile, docker-compose.yml, deploy/render.yaml,
  .github/workflows/ci.yml, .nvmrc "22", .python-version "3.13").
- Migration 0001 (events/reports/photos + seed event), idempotent report create with
  canonical `payload_hash`, photo upload with client/server SHA-256 + size cap 10 MiB +
  24 MP decompression-bomb guard, local-disk storage driver, demo-mode summary endpoint.
- Offline draft + photo capture (compressed), outbox sync v1, Form/List tabs, demo banner,
  disclaimer ("not an official report"), trilingual i18n scaffolding (EN/HI/OR —
  **all HI/OR strings NEEDS NATIVE SPEAKER REVIEW**), icons (PIL-generated 192/512/maskable).
- 12 backend tests (`test_thin_slice.py`).

### Gate 0 — PostGIS gate (real database, root-less)
- PostgreSQL **17.6** + PostGIS **3.5** installed via micromamba (conda-forge) at
  `/home/user/mamba/envs/pg`, cluster at `/home/user/pgdata` (user `crop`, trust auth,
  port **5433**, db `crop_evidence`).
- `alembic upgrade head` on real PG ✓ (seed row `1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b`;
  `spatial_ref_sys` untouched) · `alembic check` clean · downgrade/upgrade round trip ✓
  (incl. migration 0002) · 12/12 legacy tests on both backends.

### Phase 2 — PostGIS gate, sync reliability, receipts & CI (BUILT AND TESTED)
- **Backend** (11 new tests in `tests/test_phase2.py`): `POST /submit` (receipt,
  idempotent repeat, `MISSING_PHOTOS`/`PHOTO_SET_MISMATCH`/`SUBMIT_CONFLICT`),
  `PATCH /intimation` (validation + receipt), photo immutability + `SHA256_MISMATCH`
  code, strict conflict order (404→403→410), `FOR UPDATE` row locks (no-op SQLite),
  summary +photo_count +window_72h_status, `compute_72h_status` domain function,
  migration 0002 (docket_number 64, `ix_reports_submitted_at`), thread-race tests.
- **Frontend** (17 tests): sync chain hardening (readiness gates, multi-pass flush),
  per-photo resume, `MISSING_PHOTOS` recovery, SHA retry ≤3 vs park, 410 wipe + notice,
  Web Locks fallback, `backoffDelayMs`, `window72h.ts` mirror; 3-photo slots (WIDE
  required) with retake/replace/remove **until** Confirm & Send (D1 freeze); receipt
  display; post-freeze **IntimationForm** (docket + time) queuing PATCH offline.
- **CI**: `.github/workflows/ci.yml` — backend job (postgis/postgis:16-3.4 service,
  alembic upgrade+check, pytest vs PG **and** vs SQLite) + frontend job (Node from
  .nvmrc, npm ci, npm test, npm run build, budget gate 150 kB gzip / 500 KiB precache).
- **Budgets (measured)**: main JS 111.81 kB gzip (< 150 kB); Workbox precache 417.58 KiB
  / 13 files (< 500 KiB).
- **Scripts**: `scripts/check-budgets.mjs` (parses dist/index.html + sw.js precache),
  `scripts/verify-deploy.sh` (post-deploy smoke, no credentials).

## 2. COMPLETED BUT UNVERIFIED in real conditions (🟡)

| Item | State | What's missing |
|---|---|---|
| CI workflow | 🟡 file written, syntax-plausible | **never executed on GitHub** — must confirm green on first push |
| Deploy smoke | 🟡 `scripts/verify-deploy.sh` written, `bash -n` clean | needs live Render/Vercel URLs + user credentials (Gate 0.3) |
| Manual offline flow | 🟡 logic covered by tests | the checklist item "2 photos offline → freeze → amber → reconnect → receipt" needs a **human/airplane-mode run** |
| Real-device behaviour | 🟡 | iOS Safari camera/IndexedDB quirks, low-end Android quota — untested |
| HI/OR translations | 🟡 strings exist and render | **NEEDS NATIVE SPEAKER REVIEW** (standing rule; Phase 3) |

## 3. PLANNED — not implemented (do not assume any of this exists)

- **Phase 3**: native-speaker review of HI/OR; subset Odia+Devanagari woff2 fonts +
  precache; full 72-hour guidance UI + helpline 14447 + intimation guidance (the current
  IntimationForm is the minimal Phase-2 recorder only); consent v2 (versioned text);
  device wipe ("Delete my data from this device", offering server-delete FIRST — no DELETE
  endpoint exists); Evidence Packet (print CSS, language + English, honest receipt state).
- **Phase 4**: officer JWT, `GET /reports` (paginated, filters, detail, review status),
  map view (react-leaflet), tombstone delete (null PII **and** payload_hash, photo file
  cleanup, `REPORT_REDACTED` audit), audit hash chain, CSV export with injection guards,
  masked phones, Supabase Storage driver + signed URLs, rate limits.
- **Phase 5**: dHash duplicate scan, EXIF DateTimeOriginal/GPS extraction before
  compression, time/GPS/cross-photo distance trust flags (never auto-reject), flood layer
  (Sentinel-1 time-boxed or synthetic SAMPLE DATA), `ST_SimplifyPreserveTopology`, GiST
  geography index, `flood_signal` computation at submit.
- **Phase 6**: demo mode polish (health pill, simulated offline, injected 503,
  duplicate-resend demo), Playwright offline→online E2E, airplane-mode device testing,
  demo purge job (mechanism undecided — decision D6), README final with diagram.
- Also never created (discussed only): frontend officer/auth stubs, `imagehash`
  dependency (planned pin 4.3.1 at Phase 5), rate limiting.

## 4. Bug register — everything found & FIXED (16 entries; full detail in `REPORT.md` §4 + Phase 2 addendum)

| # | Sev | Summary | Status |
|---|---|---|---|
| BUG-1 | P0 | Alembic `op.execute()` seed call would TypeError (keyword-only arg) | fixed |
| BUG-2 | P1 | Concurrent same-kind photo uploads → unhandled IntegrityError 500 + orphan file | fixed |
| BUG-3 | P1 | Bogus `event_id` → FK violation 500 | fixed |
| BUG-4 | P1 | Decompression-bomb guard ran after full decode | fixed (MAX_IMAGE_PIXELS at import) |
| BUG-5 | P2 | Photo metadata unvalidated (dead `PhotoUploadMeta` schema) | fixed |
| BUG-6 | P2 | Frontend sent photo ops while create op still pending → 404 wedging | fixed (chain gates) |
| BUG-7 | P2 | "Synced" shown while offline with ops queued | fixed |
| BUG-8 | P2 | `event!` deref crash on fast submit | fixed |
| BUG-9 | P2 | IndexedDB QuotaExceeded = silent data loss | fixed (localized message) |
| BUG-10 | P2 | Labels not associated with inputs (WCAG 4.1.2) | fixed |
| BUG-11 | P3 | Wrong error message on compression failure | fixed |
| BUG-12 | P3 | Parked ops excluded from pending count → false "synced" | fixed |
| BUG-13 | P3 | Dead `ReportUpsertResult` schema | removed |
| BUG-14 | P2 | `alembic check` index drift (model vs migration) | fixed (`__table_args__`) |
| BUG-15 | **P0** | psycopg3 `rowcount == -1` on `ON CONFLICT DO NOTHING` → every create 500 on real PG (SQLite masked it) | fixed (insert→commit→read-back) |
| BUG-16 | P1 | SQLite naive datetimes → non-identical receipts + intimation 500 | fixed (`to_utc` + schema validators) |

**Unresolved bugs: none known.** Open *risks* (not bugs): untested real-device behaviour,
unrun CI, unreviewed translations, Render free-tier sleep/ephemeral-disk trade-offs.

## 5. Test inventory (what actually runs)

**Backend — 23 tests** (`backend/tests/`):
- `test_thin_slice.py` (12): health, active event, create idempotency (same/different
  payload), payload hash tz-insensitivity, photo upload+retry, sha mismatch 422, size 413,
  meta validation 422, event validation 422, summary (submitted-only, no PII), demo guard.
- `test_phase2.py` (11): matrix 1 dup PUT 201→200 + tz-normalised + mutated 409; matrix 2
  deleted-at precedence (403/410/404 across all endpoints); matrix 3 thread races (report
  PUT {200,201}+1 row; same-kind photo {201,409}+1 file, no orphans); matrix 4 submit flow
  (premature→exact missing ids→receipt→identical repeat→SUBMIT_CONFLICT→PHOTO_SET_MISMATCH→
  post-submit behaviours→empty/dup 422); matrix 4b/4c edge 422s; matrix 5 SHA code; matrix 6
  intimation validation; matrix 6b window statuses incl. NOT_APPLICABLE; matrix 7 summary
  exclusions + zero PII.

**Frontend — 17 tests** (Vitest + fake-indexeddb):
- `sync.test.ts` (9): happy-path strict order + receipt; per-photo resume; create 503
  gate; SHA retry-then-succeed (3 attempts); validation park (1 call); MISSING_PHOTOS
  recovery; 410 wipe + no resurrection; concurrent-flush guard; backoff monotonic+bounded;
  intimation chain order + receipt intact. *(The Phase 2 spec asked for 8; 9 were written.)*
- `window72h.test.ts` (7): all five statuses + exact-deadline boundary + Date inputs.

**Never tested** (honest list): browser E2E, real devices, live deploy, CI runtime,
PWA install/offline-cache behaviour in a real browser, load/performance, security
penetration.

## 6. Workspace/git status (⚠️ important)

- **Version control: ✅ GitHub** — the user pushed the project themselves on 2026-12-10,
  right after the handover docs were written (repo URL not recorded here; ask the user or
  run `git remote -v` in a clone). The push predates a small docs amendment correcting the
  earlier "no git repo" wording — the GitHub doc copies may still say that; ignore it.
  Next agent should check the repo's **first CI run** status (was 🟡 unverified).
- A full workspace audit (file counts, sizes, persistence risks) is in
  `PROJECT_MASTER_CONTEXT.md`… no — in `SETUP_AND_EXECUTION.md` §7 and below.

### Quick audit numbers (2026-12-10)
- Clean source: **25 files** backend (≈2,207 LOC Python incl. tests+migrations),
  **42 files** frontend (≈2,450 LOC TS/TSX/JSON), ~15 root/ops files. All present ✓
  (re-listed by `find` during handover; nothing missing from the tree).
- Generated/heavy dirs (likely **NOT** preserved in session snapshots — reinstall needed):
  `backend/.venv` (~130 MB), `frontend/node_modules` (~140 MB), `frontend/dist`,
  `/home/user/mamba` (506 MB — the PG+PostGIS env), `/home/user/pgdata` (71 MB — DB data),
  `__pycache__`, `.pytest_cache`, `.local/`.
- Probably preserved (not on the exclusion list): `tools/bin/micromamba` (19 MB binary),
  all source, `REPORT.md`, `README.md`.
- Junk that can be ignored: `.local/share/vitest/…`, `frontend/tsconfig.tsbuildinfo`.
- No files were lost at handover time; no pending unsaved edits (all six handover docs +
  code written via tools = persisted).
