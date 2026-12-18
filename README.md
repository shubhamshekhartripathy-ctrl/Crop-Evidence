# Crop Damage Evidence Companion (EN / HI / OR)

An **offline-first PWA** that helps farmers hit by cyclone or flood damage collect, keep and
share **evidence of crop loss** — seeded with Odisha scenarios.

> **This is NOT an official report.**
>
> This app helps you collect and keep evidence of crop damage. It does **not** file an
> insurance intimation, claim or relief application, and it does not decide eligibility.
> **Syncing this app is NOT reporting your loss** — you must still report within 72 hours
> through the Crop Insurance app, helpline **14447**, your insurer, your bank, or the
> agriculture office.
>
> **Hindi (NEEDS NATIVE SPEAKER REVIEW):** यह एक आधिकारिक रिपोर्ट नहीं है। यह ऐप बीमा सूचना,
> दावा या राहत आवेदन दर्ज नहीं करता है। इस ऐप को सिंक करना रिपोर्ट दर्ज करना नहीं है —
> कृपया 72 घंटों के भीतर हेल्पलाइन 14447 या आधिकारिक चैनलों से रिपोर्ट करें।
>
> **Odia (NEEDS NATIVE SPEAKER REVIEW):** ଏହା ଏକ ସରକାରୀ ରିପୋର୍ଟ ନୁହେଁ। ଏହି ଆପ୍ ବୀମା ସୂଚନା,
> ଦାବି କିମ୍ବା ଆର୍ଥିକ ସହାୟତା ଆବେଦନ ଦାଖଲ କରେ ନାହିଁ। ଆପ୍ ସିଙ୍କ କରିବା ରିପୋର୍ଟ ଦାଖଲ ନୁହେଁ —
> ଦୟାକରି 72 ଘଣ୍ଟା ମଧ୍ୟରେ ହେଲ୍ପଲାଇନ୍ 14447 କିମ୍ବା ସରକାରୀ ମାଧ୍ୟମରେ ରିପୋର୍ଟ କରନ୍ତୁ।

All Hindi and Odia strings in `frontend/src/i18n/{hi,or}.json` carry
`"__meta__": { "status": "NEEDS NATIVE SPEAKER REVIEW" }` — they must be reviewed by a
native speaker before release.

---

## Phase status

| Phase | Scope | Status |
|---|---|---|
| 1 | Thin slice: monorepo, Docker PostGIS, Alembic, one form + one photo saved offline, synced and listed; demo banner + upload limit from day one | **DONE (this tag)** |
| 2 | Reliability: submit + receipts, per-photo resume, Web Locks, backoff matrix, 403/409/410 tests, 3-photo freeze at Confirm & Send, intimation recorder, real-PostGIS CI | **DONE (this tag)** |
| 3 | Farmer experience: full i18n (en/hi/or, 183 keys), 72-hour guidance UI, helpline + intimation, consent v2, device wipe, Evidence Packet, subset fonts | **DONE (this tag)** |
| 4 | Officer dashboard + privacy: JWT, filters, map, review, tombstone delete, audit chain, CSV, Supabase Storage (demo purge cron → Phase 6) | **DONE (4A + 4B)** |
| 5 | Trust signals + flood layer: EXIF-before-canvas, dHash duplicates, advisory flags, PostGIS flood zones + signal, officer overlay | **DONE** |
| 6 | Demo mode (`?demo=1`), Playwright offline→online E2E (byte-level EXIF strip proof), 24h purge + schedulers, auto-wake sync, CI e2e job, airplane-mode checklist | **DONE** |

**Cut order if short of time:** CSV export → audit chain → dHash → flood layer.
**Never cut:** offline reliability, idempotency, privacy + consent, the "not an official
report" warning.

---

## Tests & CI (Phase 2–6)

Both backends are tested continuously — SQLite for speed, **real PostGIS** for truth:

```bash
# Backend — SQLite (fast)
cd backend && .venv/bin/python -m pytest -q          # 116 tests (+1 PG-only EXPLAIN skip)

# Backend — real PostGIS (conda-forge PG 17 + PostGIS 3.5 in this repo's setup)
export DATABASE_URL="postgresql+psycopg://crop@localhost:5433/crop_evidence"
export TEST_DATABASE_URL="$DATABASE_URL"
.venv/bin/alembic upgrade head && .venv/bin/alembic check
.venv/bin/python -m pytest -q                        # 117 tests (incl. EXPLAIN proof)

# Frontend
cd frontend && npm test                              # Vitest + fake-indexeddb, 93 tests (+1 skip)
npm run build
node ../scripts/check-budgets.mjs                     # main JS < 150 kB gzip, precache < 650 KiB
grep -cE "Officer|leaflet|Demo" dist/sw.js            # must print 0 (officer/map/demo never precached)

# Playwright E2E (chromium; webServers boot FastAPI on /tmp/crop-e2e.db + vite preview)
npx playwright install chromium                       # once; browsers live OUTSIDE the repo
npm run test:e2e                                      # 3 tests: offline→online proof, officer smoke, demo gate

# Post-deploy smoke (demo or non-demo: EXPECT_DEMO=false flips the expectations)
EXPECT_DEMO=true ./scripts/verify-deploy.sh <FRONTEND_URL> <API_URL>

# Rebuild the 4 subset font files (needs fonttools + brotli, network)
bash scripts/subset-fonts.sh                          # -> frontend/public/fonts/*.woff2
```

CI (`.github/workflows/ci.yml`) runs three jobs: **backend** (PostGIS service:
migrations + `alembic check` + both pytest suites), **frontend** (Vitest + budgets),
**e2e** (setup-python + `pip install -r backend/requirements.txt` + chromium + the
Playwright suite against its own SQLite file — no PostGIS needed there).

### Officer console env vars (Phase 4)

| Var | Where | Notes |
|---|---|---|
| `OFFICER_USERNAME` / `OFFICER_PASSWORD_HASH` | backend | login credential; bcrypt hash, env-only (never in the frontend) |
| `JWT_SECRET` | backend | HS256 secret, ≥32 chars; tokens expire in 60 min |
| `DEMO_MODE` | backend | `true` enables `POST /auth/demo-login` (else 404) + demo masking rules |
| `RATE_LIMIT_ENABLED`, `RATE_LIMIT_AUTH_PER_MIN`, `RATE_LIMIT_WRITE_PER_MIN` | backend | sliding-window limiter (auth 10/min, writes 120/min); tests bypass by default |
| `STORAGE_BACKEND` | backend | `local` (HMAC signed URLs) or `supabase` |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` / `STORAGE_BUCKET` | backend | bucket default `crop-evidence-photos`; sign endpoint uses `{"expiresIn": n}` |
| `STORAGE_SIGNING_SECRET` | backend | local signed-URL HMAC key (falls back to `JWT_SECRET`) |
| `VITE_DEMO_MODE` | frontend | `true` shows the Demo Officer button on `/officer` |
| `VITE_API_BASE_URL` | frontend | defaults to `http://localhost:8000` |

`.github/workflows/ci.yml` runs all of the above on every push/PR against a
`postgis/postgis:16-3.4` service container. `scripts/verify-deploy.sh <frontend-url>
<api-url>` is the post-deploy smoke check (no credentials needed).

Tooling notes: frontend installs use `legacy-peer-deps` (`frontend/.npmrc`) because
npm 10's arborist crashes walking vitest's optional browser peers; Node 22 (`.nvmrc`)
because vitest 5's error reporter uses `Map.groupBy` (component tests need ≥22.22 for
jsdom 31 / undici 8). Precache budget moved 500 → 650 KiB in Phase 3 for the subset
fonts — measured 417.58 → 614.26 KiB, decision D7 in `DECISIONS_AND_HISTORY.md`.

---

## Architecture

```
  ┌──────────────────────────────────────┐            ┌───────────────────────────────────────┐
  │ Farmer PWA (offline-first)           │            │ Officer Dashboard (lazy route+map)    │
  │  React+TS+Vite+Tailwind · Dexie      │            │  JWT / demo login · filters · map     │
  │   drafts · photo blobs · outbox      │            │  trust panel · audit chain · CSV      │
  │  Service worker: precache shell+fonts│            └──────────────────┬────────────────────┘
  │   NetworkOnly /api · OSM tiles       │                               │ Bearer JWT (60 min)
  └───────────────┬──────────────────────┘                               │
                  │ PUT /reports/{id} → photos → submit (outbox chain)   │
                  │ X-Upload-Token · payload_hash freeze · sha256 verify │
                  ▼                                                      ▼
  ┌──────────────────────────────────────────────────────────────────────────────────────┐
  │ FastAPI (Render free tier)  ·  idempotent writes · trust flags at upload · tombstone │
  │  POST /admin/purge (X-Purge-Secret, fail-closed)  ← pg_cron+pg_net daily 23:00 IST   │
  │  signed photo URLs (HMAC, 300 s) · rate limiter · X-Request-ID · demo gates          │
  └───────────────┬──────────────────────────────────┬───────────────────────────────────┘
                  │ SQLAlchemy + psycopg              │ save / delete / create_signed_url
                  ▼                                  ▼
  ┌──────────────────────────────┐    ┌──────────────────────────────────────────────┐
  │ Supabase Postgres + PostGIS  │    │ Supabase Storage (private bucket)            │
  │  reports · photos · audit    │    │  photo bytes · tombstone deletes via         │
  │  flood_zones (GiST 500 m)    │    │  storage_cleanup_queue on failure            │
  └──────────────────────────────┘    └──────────────────────────────────────────────┘
```

Sync model: **outbox per report, ordered `create → photos → submit → intimation`**.
Triggers: app open, `online` event (immediate flush — pending backoff reset, D27),
`visibilitychange`, one shared timer, "Sync now". Server idempotency is the real
guarantee; the outbox is best-effort scheduling. E2E proves the full chain:
offline EXIF report → packet honesty → reconnect auto-sync → DB `captured_at`/GPS
proof → signed-URL bytes with **SOI present and zero APP1 segments** (canvas
re-encode stripped the EXIF before upload).

### Measured numbers (measured, not estimated — Phase 6, 2026-12-18)

| Metric | Value |
|---|---|
| Main JS bundle | **122.59 kB gzip** (limit 150; Phase 5 was 121.83) |
| Service-worker precache | 17 entries, **628.60 KiB** (limit 650; Phase 5 was 624.86) — DemoToolbar/Officer/leaflet chunks excluded |
| `grep -cE "Officer\|leaflet\|Demo" dist/sw.js` | **0** |
| Backend tests | **116 SQLite (+1 skip) / 117 PostGIS**; `alembic check` clean (no Phase 6 schema change) |
| Frontend tests | **93 Vitest (+1 skip)**, 14 files |
| Playwright E2E | **3 tests** (offline→online APP1 proof, officer smoke, `?demo=1` gate), chromium only |
| Flood-zone query (EXPLAIN, 2 000 zones) | **2.426 ms** (GiST `ST_DWithin`, Phase 5 measurement, re-verified) |
| Photo bytes in E2E | `SOI (ff d8)` present, **0 × `ff e1` (APP1)**, `DateTimeOriginal` absent — EXIF never leaves the device |
| Zero-PII guarantees | officer list masked (demo), CSV `=+-@` prefixing, tombstone nulls + 410, audit hash chain, no localStorage secrets |

### Honest caveats

* **Locales:** Hindi and Odia strings are machine-drafted — **NEEDS NATIVE SPEAKER
  REVIEW** before any real user sees them (marked in the locale files).
* **Flood layer is synthetic `SAMPLE DATA`** (frozen polygons, `is_sample=true`);
  the schema/`source` column is ready for a real Sentinel-1 import but none is wired.
* **Render free tier cold starts:** first request after idle can take seconds; the
  pg_net purge call uses a 60 s timeout for exactly this reason (idempotent, so a
  missed day is harmless).
* **Supabase free tier auto-pauses** after ~7 days of inactivity; the Render health
  check pings the API but not Supabase — schedule a keep-alive or accept pauses.
* **GitHub scheduled workflows stop after 60 days of repo inactivity** — that is
  why `deploy/purge_cron.sql` (pg_cron + pg_net) is the primary purge scheduler and
  `.github/workflows/purge.yml` is only the fallback (D25).
* **Real-device testing:** see the airplane-mode checklist in
  `SETUP_AND_EXECUTION.md` (Android Chrome + iOS Safari caveats).

---

## Verified facts (checked 2026-12-10)

### Domain rules (re-verify before every release; store `last_checked` with the rule text)

| Rule | Status | Source |
|---|---|---|
| PMFBY localised calamity + post-harvest losses must be intimated **within 72 hours** | Confirmed | [PMFBY guide](https://agri.bot/pmfby), [scheme overview](https://sarkariyojana.com/pradhan-mantri-fasal-bima-yojana/) |
| Helpline **14447** (KRPH) accepts loss intimation | Confirmed | [PMFBY guide](https://agri.bot/pmfby) |
| Paddy inundation was dropped from localised perils in 2018 and **restored as a state-notified add-on for Kharif 2026** (5th add-on under localised calamity; SOP prerequisites by 30 Nov 2025). Bihar, Assam, coastal Odisha notified it. **Never tell a farmer they are covered** — it depends on state notification, crop and policy | Confirmed with nuance | [committee report (pmfby.amnex)](https://pmfby.amnex.co.in/pmfby/pdf/committee_report_for_defining_modalities_of_croploss_by_wild_animal_attack.pdf), [2026 overview](https://www.sarkaridarapan.com/sarkari-yojana/pm-fasal-bima-yojana-pmfby-2026) |
| Odisha Kharif 2026 enrolment extended to 15 Aug 2026 (context only) | Confirmed | [New Indian Express](https://www.newindianexpress.com/states/odisha/2026/Aug/04/pmfby-deadline-extended-till-august-15) |
| State input subsidy at ≥33% crop loss, official assessment | **NEEDS SOURCE at release** | Odisha relief guidelines (not re-verified in this pass) |

### Free-tier limits (checked 2026-12-10)

| Platform | Fact that shapes our design | Source |
|---|---|---|
| Supabase free | 2 projects, 500 MB DB, Nano compute; **pauses after ~7 days low activity** (manual resume, 1-year window); 1 GB storage + 5 GB egress; **direct connections are IPv6-only → use the Supavisor pooler (port 5432 session / 6543 transaction) from IPv4 hosts like Render** | [Supabase pausing docs](https://supabase.com/docs/guides/platform/free-project-pausing), [tier review](https://codewithsql.com/cloud-databases/postgresql/supabase), [benchmark](https://dev.to/devopsdaily/neon-vs-supabase-free-tiers-we-benchmarked-both-so-you-dont-have-to-hic) |
| Render free web service | sleeps after **15 min** idle, ~1 min cold start; **750 instance-hours/month per workspace** (one always-on service ≈ 744 h — leave room!); **ephemeral filesystem** (photos on local disk vanish on spin-down/redeploy); cron jobs are **not free** ($1/mo min) | [Render docs](https://render.com/articles/do-render-apps-sleep-or-have-cold-starts), [pricing review](https://temps.sh/blog/render-pricing-2026), [Gregale](https://gregale.dev/articles/does-render-free-tier-sleep) |
| Vercel Hobby | fine for the static PWA (200 projects, 45-min builds, 100 deploys/day); confirm bandwidth on your dashboard | [Vercel Hobby docs](https://vercel.com/docs/plans/hobby) |
| Demo purge job (phase 6) | Render cron is paid; plan **GitHub Actions scheduled workflow → PURGE_SECRET-protected endpoint**, with the caveat that GitHub disables scheduled workflows after 60 days of repo inactivity (and then the *database* goes quiet and Supabase pauses… see the pattern?) | — |

### Library versions pinned (verified against npm/PyPI on 2026-12-10)

React 19 · Vite 8.4 · vite-plugin-pwa 2.0 (Node ≥20.19) · Tailwind 4.3 (`@tailwindcss/vite`)
· Dexie 4 · TypeScript 5.8+ range *(TS 7.0.2 exists — the Go port; deliberately held back
until the CI phase)* · FastAPI 0.162 · SQLAlchemy **2.0.59** *(2.1.10 exists; staying on the
2.0 branch for GeoAlchemy2 safety)* · Alembic 1.20.1 · GeoAlchemy2 0.20 · psycopg 3.3.8 ·
Pillow 13 · pytest 9.2 · httpx 0.29. (imagehash pin DROPPED in phase 5 —
pure-Pillow dHash, D19.)

---

## Requirement flags (raised before coding, per working rule 8)

1. **"Editable until first upload attempt" vs "no new photos after submit"** — the two
   sentences imply different freeze points. **Resolution implemented:** the *payload*
   freezes at the first upload attempt (review screen precedes it; server enforces via
   immutable `payload_hash`); the *photo set* can grow until `submit` (phase 2). An
   uploaded photo id is immutable: same id + same bytes → 200, different bytes → 409,
   and `UNIQUE(report_id, kind)` means a filled slot is final. The review screen warns
   that sent photos are final. *(Flag: if farmers must be able to retake a photo, we need
   a pre-submit DELETE-photo endpoint — say so and I'll add it in phase 2.)*
2. **"Local disk for development only" vs "Deploy at once"** — Render free has an
   **ephemeral filesystem**, so phase 1 deploys with the disk driver knowing photos die on
   redeploy; `storage.py` is a 20-line interface so the Supabase private-bucket driver
   drops in during phase 4 (the privacy phase). Demo-grade until then — stated plainly.
3. **Demo purge scheduling on free tiers** — Render cron is paid (see table above).
   Deferred to phase 6; GitHub Actions cron is the working plan.
4. **`photos.location?` has no type in the spec** — implemented as `location_lat`,
   `location_lon` floats + `gps_accuracy_m`. Plain floats keep phase 1 portable; revisit
   `geography(Point,4326)` if the flood-signal query needs a spatial index.
5. **`intimated_at` "in the future"** — server compares against **server UTC at write
   time** (±15 min clock-skew grace); the client warns offline using device time labelled
   "Based on device clock". Strict rejection of any future value would break legit phones
   with skewed clocks; flag removed if you disagree.
6. **Phase-1 "listed" vs officer-only `GET /reports`** — resolved by a **demo-only**
   `GET /api/v1/reports/summary` that returns *zero* personal fields and 404s when
   `DEMO_MODE=false`. The officer route (paginated, PII, JWT) arrives at its spec path in
   phase 4.

---

## Design decisions (interview prep)

| Decision | Why |
|---|---|
| Client-generated report/photo UUIDs + `INSERT … ON CONFLICT (id) DO NOTHING` | Idempotent create without a read-modify-write race; a lost response is simply retried. `db.insert_ignore()` picks the dialect insert (PG for prod, SQLite for tests) because SQLAlchemy's generic `insert()` has no ON CONFLICT helper. |
| Canonical `payload_hash` computed **from the validated Pydantic model** (`model_dump(mode="json")` → `_normalize` → sorted keys, fixed separators) | "Identical payload" must mean *semantically* identical: `2026-12-01T10:00+05:30` and `04:30Z` hash the same (proved in tests), while one edited name hashes differently → 409. Hashing raw request bytes would fail both ways. Immutable after first send; removed on deletion (a hash of personal data is still derived from it). |
| Conflict order **token(403) → deleted(410) → payload(409/200)** on every write | Deterministic behavior for retried queues: a queued photo upload after a delete must not resurrect data (410 is terminal client-side), and a wrong token must not leak whether a report exists or was deleted. |
| Upload token generated on device (256-bit), sent in `X-Upload-Token`, stored as `sha256`, compared with `hmac.compare_digest` | The DB never holds a usable credential; constant-time compare defeats timing probes; header (not URL) keeps it out of logs/Referrers. Clearing browser data loses edit/delete access — stated in the UI copy plan. |
| SHA-256 in the **storage key** | A conflicting upload can never overwrite the first file: different bytes produce a different key *and* a 409 before storage. |
| `VARCHAR+CHECK` enums (`native_enum=False`), `JSON().with_variant(JSONB,"postgresql")` | Uppercase codes stay readable in `SELECT`s and portable to SQLite, so unit tests run in 0.5 s without Docker; prod still gets JSONB per spec. |
| `include_object` hook excluding `spatial_ref_sys`/tiger/topology | Without it, `alembic revision --autogenerate` after `CREATE EXTENSION postgis` proposes dropping PostGIS's bookkeeping tables. Guarded from the very first migration so the trap never arms. |
| Service worker: precache shell, **`NetworkOnly` for `/api/*` and `*.supabase.*`** | Private data must never enter Cache Storage. The API is uncached → the active event is cached in IndexedDB after each successful fetch **plus** a bundled fallback event, so a draft can be created with zero network. |
| Outbox with `nextAttemptAt`, exponential backoff + jitter, parked ops for 403/409/422, terminal 410 | Slow-cold-start Render (≈1 min wake) and flaky rural networks are the normal case, not the exception. Server idempotency makes every retry safe. |
| Web Locks (`navigator.locks`) with in-memory fallback | Two sync runs (timer + `online` event) racing would double-send; the lock serialises them. The server stays correct even without it — the lock is belt, idempotency is braces. |
| `navigator.onLine` used only as a *label* | It lies (connected Wi-Fi with no internet). Sync always attempts the network; failures reschedule. |

## Limitations (say these out loud in the interview)

* Device clock, GPS and photo **content can all be spoofed**. SHA-256 proves only that
  bytes arrived unchanged. The phase-4 audit hash chain reveals casual edits but **not an
  administrator who rewrites the whole chain**. Nothing here is "verified" or "fraud" —
  trust signals only guide a human reviewer.
* A `<input type="file" capture>` button cannot *prove* a photo came from the camera;
  `capture_source` is **client-reported**. Gallery GPS/time is selection-time, not
  capture-time.
* Phase 1 photos are stored on an **ephemeral disk** in deployment (see flags).

## Repo layout

```
backend/           FastAPI + SQLAlchemy + Alembic (app/, alembic/, tests/)
frontend/          PWA (src/db.ts = Dexie, src/lib/sync.ts = outbox, src/i18n/ = locales)
docker-compose.yml PostGIS 16 for dev (host port 5433)
deploy/render.yaml API blueprint (Render free)   frontend/vercel.json (PWA headers)
Makefile           db-up / migrate / api / web / test-api / build-web
```

## Commands

```bash
# 0. prerequisites: Docker, Node >=20.19, Python 3.12+
make db-up                     # PostGIS in Docker
cd backend && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
make migrate                   # alembic upgrade head (seeds the SAMPLE event)
make api                       # http://localhost:8000  (docs at /docs)
cd frontend && npm install && npm run dev   # http://localhost:5173

make test-api                  # 12 tests
make build-web                 # PWA production build
```

Deploy (needs your accounts — nothing here can log in for you):

```bash
# Frontend → Vercel
cd frontend && npx vercel --prod      # set VITE_API_URL=https://<api>.onrender.com
                                      # set VITE_DEMO_MODE=true
# Backend → Render: push repo, New Blueprint from deploy/render.yaml, then set
#   DATABASE_URL  = Supabase POOLER url, port 5432 (session mode!)
#   CORS_ORIGINS  = ["https://<app>.vercel.app"]
# Supabase: create free project → alembic runs CREATE EXTENSION postgis itself.
# Remember: Supabase free pauses after ~7 days of inactivity; the health check
# on Render pings the API but NOT Supabase. Plan a keep-alive or accept pauses.
```

## Verification checklist (Phase 1)

1. `make db-up` → `docker compose ps` shows `db` healthy.
2. `make migrate` → `\dt` in psql shows `events, reports, photos`; `spatial_ref_sys`
   untouched; `SELECT * FROM events` shows the SAMPLE row. `alembic downgrade base` then
   `upgrade head` round-trips.
3. `make test-api` → **12 passed** (create/retry/conflict/403/410-order, unknown-event
   and future-time 422s, photo idempotency/409/422/413, invalid coordinates 422,
   summary has no PII keys).
4. `curl localhost:8000/api/v1/health` → `{"status":"ok","db":"ok",...}`.
5. `curl localhost:8000/api/v1/events/active` → seed event + `FeatureCollection` with
   `"is_synthetic": true`.
6. `npm run dev` → form renders; **EN / हिंदी / ଓଡ଼ିଆ** switch works; disclaimer + tel:14447
   button visible in all three; `?demo=1` shows the amber demo banner.
7. Fill the form + attach a photo → Review screen warns about the freeze → Send.
   DevTools ▸ Application ▸ IndexedDB ▸ `crop-evidence` holds draft, photo blob, outbox.
8. DevTools offline → reload → everything persists; edit is blocked after send.
9. Back online → "Sync now" → Network tab shows `PUT /api/v1/reports/{id}` and
   `PUT …/photos/{id}` with `X-Upload-Token` **header** (token never appears in a URL),
   `client_sha256` in the form body. Green "Synced".
10. Repeat the sync → server answers 200 `unchanged` (no duplicate rows).
11. `curl localhost:8000/api/v1/reports/summary` → JSON contains no
    `farmer_name/phone/village/survey_number/insurance_application_no`.
12. Upload a >5 MB file → 413; a text file renamed .jpg → 422; same photo id with
    different bytes → 409.
13. `npm run build` → precache list contains the shell + icons and **no /api responses**
    (Cache Storage in DevTools); the "Ready for offline use" pill appears after SW install.
14. Airplane-mode test on a real Android phone (iOS if available): open the app, fill the
    form, take a photo, send — everything queues; leave airplane mode; auto-sync completes.

(Measured numbers moved up — see “Measured numbers” under Architecture.)

## Privacy & security notes

* **"Delete my data from this device"** (phase 3) wipes local data and warns about
  unsynced drafts; it does **not** delete server copies — a separate server delete is
  offered *first*. Tombstone delete (phase 4) nulls PII **and** `payload_hash`, deletes
  photo files, appends `REPORT_REDACTED`, and every later write returns 410.
* Audit events (phase 4) never log name/phone/village/survey/application numbers, and are
  appended under a row lock so the hash chain cannot fork.
* CSV export (phase 4) prefixes cells starting with `= + - @ \t \r` with `'`.
* Consent notice (in the farmer's language) must be accepted before anything is saved;
  `consent_at` + `consent_version` travel inside the immutable payload.
* Demo mode: banner, `is_seed` markers, masked names/phones for non-seed reports, and a
  24-hour purge of visitor reports (phase 6).
* PWA icon is an AI-generated placeholder (`frontend/design-assets/icon-source.png`) —
  replace before release.
