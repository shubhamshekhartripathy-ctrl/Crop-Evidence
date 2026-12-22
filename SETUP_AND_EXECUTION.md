# SETUP_AND_EXECUTION.md — Crop Damage Evidence Companion
> **HANDOVER DOCUMENT 6 of 6.** Install, run, build, test — plus what must be rebuilt in a
> fresh session. Every command below was executed successfully in this workspace on
> 2026-12-10 unless marked otherwise. Paths assume the repo root `/home/user`.

---

## 1. Environment prerequisites

| Tool | Version pinned | Where |
|---|---|---|
| Python | 3.13 (`.python-version`) | system python3.13 + `backend/.venv` |
| Node | ≥20.19; **22 used** (`.nvmrc`) | system node (sandbox had v20.20.2 — tests pass, but use 22 for the vitest error reporter) |
| PostgreSQL + PostGIS | 17.6 + 3.5 via micromamba (root-less) OR Docker `postgis/postgis:16-3.4` OR Supabase | see §2 |
| micromamba | 2.10.0 | `tools/bin/micromamba` (MAMBA_ROOT_PREFIX=/home/user/mamba) |

Python deps (`backend/requirements.txt`, all pinned & verified 2026-12-10):
fastapi 0.162.0, uvicorn[standard] 0.56.0, SQLAlchemy 2.0.59, alembic 1.20.1,
GeoAlchemy2 0.20.0, psycopg[binary] 3.3.8, pydantic 2.14.3, pydantic-settings 2.16.4,
python-multipart 0.0.34, Pillow 13.0.0, pytest 9.2.0, httpx 0.29.0.
(Phase 5 will add `imagehash==4.3.1` — version not yet re-verified.)

Frontend deps (`frontend/package.json`): dexie 4, react/react-dom 19, workbox-window 7,
vite 8.4.2, vite-plugin-pwa 2.0.0, @vitejs/plugin-react 6.2, tailwindcss 4.3.5 +
@tailwindcss/vite, typescript ~5.9, vitest 5.1.2, fake-indexeddb 6.2.9, @types/*.
**`frontend/.npmrc` sets `legacy-peer-deps=true`** (npm 10 arborist crash workaround) —
do not delete it; `npm ci` honors it automatically.

---

## 2. Database setup

### Option A — this sandbox's existing cluster (fastest if files survived)
```bash
/home/user/mamba/envs/pg/bin/pg_ctl -D /home/user/pgdata \
  -l /home/user/pgdata/log -o "-p 5433 -k /tmp" start
/home/user/mamba/envs/pg/bin/psql -h localhost -p 5433 -U crop -d crop_evidence -c "select postgis_version();"
```
(If this works, skip to §3.)

### Option B — rebuild root-less PostGIS with micromamba (if `/home/user/mamba` or `pgdata` is gone)
```bash
export MAMBA_ROOT_PREFIX=/home/user/mamba
/home/user/tools/bin/micromamba create -y -n pg -c conda-forge postgresql=17 postgis=3.5
/home/user/mamba/envs/pg/bin/initdb -D /home/user/pgdata -U crop --auth=trust --encoding=UTF8
/home/user/mamba/envs/pg/bin/pg_ctl -D /home/user/pgdata -l /home/user/pgdata/log -o "-p 5433 -k /tmp" start
/home/user/mamba/envs/pg/bin/psql -h localhost -p 5433 -U crop -d postgres \
  -c "CREATE DATABASE crop_evidence;"
/home/user/mamba/envs/pg/bin/psql -h localhost -p 5433 -U crop -d crop_evidence \
  -c "CREATE EXTENSION postgis; SELECT postgis_version();"   # expect 3.5.x
```
(If `tools/bin/micromamba` itself is gone: `curl -Ls https://micro.mamba.pm/api/micromamba/linux-64/latest | tar -xvj bin/micromamba` → put it at `tools/bin/micromamba`.)

### Option C — Docker (for machines that have it)
```bash
docker compose up -d db        # postgis/postgis:16-3.4 on host port 5433
```

### Option D — Supabase (deploy)
Use the **Supavisor pooler** URL (session mode, port 5432) — direct connections are
IPv6-only on the free plan. Set it as `DATABASE_URL` (see `deploy/render.yaml` comments).

**Test connection string used everywhere below:**
`postgresql+psycopg://crop@localhost:5433/crop_evidence` (trust auth, no password).

---

## 3. Install & run

```bash
# Backend
cd backend
python3.13 -m venv .venv
.venv/bin/pip install -r requirements.txt

# Migrations (DATABASE_URL env var wins over app settings)
export DATABASE_URL="postgresql+psycopg://crop@localhost:5433/crop_evidence"
.venv/bin/alembic upgrade head          # 0001 initial + 0002 phase2
.venv/bin/alembic check                 # expect: "No new upgrade operations detected."
.venv/bin/alembic downgrade -1 && .venv/bin/alembic upgrade head   # round trip (optional)

# API dev server :8000
.venv/bin/uvicorn app.main:app --reload --port 8000

# Frontend (separate shell)
cd frontend
npm install          # honors .npmrc legacy-peer-deps; do NOT use npm i -D <new pkg> on npm 10
npm run dev          # Vite :5173, dev proxy /api -> :8000 (vite.config.ts)
```

`make help` lists convenience targets (`db-up`, `migrate`, `api`, `web`, `test-api`,
`build-web`) — note `make db-up`/`db-down` require Docker.

---

## 4. Test & verify (the Phase 2 checklist — all four green items reproduce with these)

```bash
# 1) Backend vs SQLite (fast; 23 tests, ~1-9 s)
cd backend && .venv/bin/python -m pytest -q

# 2) Backend vs REAL PostGIS (same 23 tests)
export DATABASE_URL="postgresql+psycopg://crop@localhost:5433/crop_evidence"
export TEST_DATABASE_URL="$DATABASE_URL"
.venv/bin/python -m pytest -q
# (unset TEST_DATABASE_URL or set it to "" to fall back to SQLite — per-call `unset`!)

# 3) Frontend (17 tests)
cd frontend && npm test                  # vitest run; setup loads fake-indexeddb

# 4) Production build + budgets
npm run build                            # tsc -b && vite build
node ../scripts/check-budgets.mjs        # expect "BUDGET OK": JS ≤150 kB gzip, precache ≤500 KiB

# Post-deploy smoke (Gate 0.3 — needs live URLs; NOT run in sandbox)
./scripts/verify-deploy.sh https://<frontend-url> https://<api-url>
```

**CI:** `.github/workflows/ci.yml` runs on every push/PR: backend job with a
`postgis/postgis:16-3.4` service (alembic upgrade+check, pytest vs PG, then vs SQLite),
frontend job (npm ci → npm test → npm run build → `node scripts/check-budgets.mjs`).
**Status: written, never executed on GitHub** (no repo remote exists yet).

---

## 5. Configuration / environment variables

| Variable | Used by | Meaning / default |
|---|---|---|
| `DATABASE_URL` | alembic/env.py (wins), app/config | SQLAlchemy URL; prod = Supabase **pooler** |
| `TEST_DATABASE_URL` | tests/conftest.py | set ⇒ tests run on that DB (real PG); unset/empty ⇒ file SQLite |
| `DEMO_MODE` | app/config → `/summary` guard | "true" enables the PII-free demo summary; false ⇒ 404 |
| `STORAGE_DIR` | app/config → storage.py | photo root (default `backend/var/storage`; Render blueprint: `/var/data/storage`) |
| `CORS_ORIGINS` | app/config | allowed origins (Render: the Vercel URL) |
| `MAX_UPLOAD_BYTES` etc. | app/config | upload cap 10 MiB, 24 MP pixel cap (see config.py) |
| `VITE_API_URL` | frontend build | API base; empty ⇒ same-origin/proxy |

Sensitive values (Supabase passwords, tokens) live in deployment dashboards — never in
the repo (`deploy/render.yaml` marks them `sync: false`).

---

## 6. Migrations reference

| Migration | Up | Down |
|---|---|---|
| `20261210_0001_initial_core_tables` | events, reports, photos (+CHECK enums, JSONB variant, indexes, seed event `1f2e3d4c-…`) | drop all |
| `20261210_0002_phase2_reliability` | `docket_number` VARCHAR(60→64); create `ix_reports_submitted_at` | drop index; revert length |

Rule discovered in Gate 0 (**BUG-14**): every index must be declared in **both** the
migration and the model's `__table_args__` — `alembic check` enforces parity. Seed data
inserts must bind params via `op.get_bind().execute(text, params)` (**BUG-1**), and
`spatial_ref_sys` must never be touched.

---

## 7. Fresh-session recovery audit (workspace persistence)

**Verified present at handover (all source + docs):** backend/ (25 clean files),
frontend/ (42 clean files), scripts/ (2), .github/workflows/ci.yml, Makefile,
docker-compose.yml, deploy/render.yaml, README.md, REPORT.md, .gitignore, .nvmrc,
.python-version, this handover set (6 files). **Nothing was lost at handover time.**

**Likely NOT preserved in session snapshots** (dependency/build/data dirs are excluded by
the platform; the 506 MB mamba env and 71 MB pgdata exceed snapshot economics):
`backend/.venv`, `frontend/node_modules`, `frontend/dist`, `/home/user/mamba/**`,
`/home/user/pgdata/**`, `__pycache__`, `.pytest_cache`, `frontend/tsconfig.tsbuildinfo`.
→ **Rebuild with §2 Option B + §3 install steps** if missing. `tools/bin/micromamba`
(19 MB) is probably preserved; re-download per §2 if not.

**Missing by design (not lost):** nothing — the project is **on GitHub** (user pushed it on
2026-12-10; ask for the repo URL). In a fresh session, clone it to restore the full tree,
then rebuild dependencies per §2–3. Note: that push predates a tiny docs amendment
(correcting "no git repo" wording) — the doc copies in the repo may be one revision stale.

**Nothing needs manual recovery beyond the reinstalls above.** No unsaved edits existed;
all files were written through persistent tool calls.

---

## 8. Known tooling gotchas (avoid repeating our debugging)

1. `npm i -D <new-package>` on npm 10.8.2 crashes arborist (`edgesOut`) — add the dep to
   `package.json` manually and run plain `npm install`, or temporarily drop `.npmrc`'s
   legacy-peer-deps (we fixed it via `.npmrc`; incremental installs still crash — a clean
   `rm -rf node_modules package-lock.json && npm install` works).
2. Vitest: fake ONLY `Date` (`vi.useFakeTimers({toFake:["Date"]})`) — full timer faking
   hangs fake-indexeddb.
3. `navigator.locks` must be typeof-guarded (tests run in Node).
4. Sandbox bash: `export VAR=...` leaks into every later command in the same call — use
   `unset` when switching test backends.
5. psycopg3 `rowcount` is `-1` for `ON CONFLICT DO NOTHING` — never branch on it (BUG-15).
6. FastAPI `JSONResponse` cannot encode datetimes — `.model_dump(mode="json")` first
   (ReceiptOut/IntimationReceiptOut already do this via validators).
7. Working from a cold sandbox: bash commands over ~120 s need `timeout` wrappers; long
   installs may need splitting.

## 9. Real-device airplane-mode checklist (Phase 6)

The E2E suite proves the offline→online chain in Chromium; this checklist
proves it on real hardware before a demo. Expect every step to pass with no
console errors and no data loss.

### Android Chrome (primary target)

1. **Install:** open the deployed frontend URL → browser menu → *Add to Home
   screen* (install prompt appears because `manifest.webmanifest` + `sw.js`
   are served — `verify-deploy.sh` checks both).
2. **Prime the shell (online):** launch from the home icon once, let it load
   fully (the service worker installs and precaches the app shell + fonts).
   Confirm the home-screen launch works a second time with airplane mode ON —
   it must open, not show a browser error page.
3. **Airplane mode ON** (full radio off, not just Wi-Fi off).
4. **Open → fill:** launch from the home icon. New report must open with the
   SAMPLE event; form, consent and photo slots all usable offline.
5. **Photo:** take/choose a photo. EXIF time + GPS land in the draft (open
   the Evidence Packet later to see capture time/GPS rows).
6. **Confirm & Send:** the report freezes and the packet shows **“Not yet
   received by server”** — honest, not an error. Do NOT close the app yet.
7. **Radio ON** (airplane mode off, any network). Within seconds the sync
   wake-up fires (`online` event, backoff bypassed — D27): the packet flips
   to the green receipt with server timestamp and the photo SHA-256.
8. **Reopen later:** packet still shows the receipt; “Synced reports” lists
   the report. Nothing re-uploads (idempotent by report id).

### iOS Safari (add-to-home-screen caveats)

- Share → *Add to Home Screen* runs the PWA in **standalone** mode; some
  iOS versions keep it in a tab. Both are acceptable for the demo — what
  matters is step 2 above works.
- **Service-worker eviction:** iOS may evict an unused SW/storage pair under
  storage pressure. If the offline shell fails to open after days of
  disuse, open the app once online to re-register, then repeat steps 2–7.
- `capture="environment"` opens the camera; backgrounding mid-capture can
  drop the file picker result — re-pick the photo (draft survives).

### Demo sample reports (Tier 1)

Run once after `alembic upgrade head`, and only when `DEMO_MODE=true`
(the default). It inserts six `is_seed` reports and is safe to re-run.

```bash
cd backend && DEMO_MODE=true .venv/bin/python -m app.seed_demo
```

Refuses with exit code 2 when `DEMO_MODE=false` unless `--force` is passed.
Not part of migrations, app startup, or pytest fixtures. The 24 h purge
does not touch these rows.

### Purge operations runbook (Phase 6, D25)

- **Primary (production demo):** `deploy/purge_cron.sql` — run once in the
  Supabase SQL editor after replacing `API_PUBLIC_URL` + `PURGE_SECRET`.
  Schedule: daily 17:30 UTC (23:00 IST). Verify with
  `SELECT * FROM cron.job WHERE jobname='crop-demo-purge';`.
- **Fallback:** `.github/workflows/purge.yml` — daily + manual
  `workflow_dispatch`, runs `python -m app.purge` with `secrets.DATABASE_URL`
  and `DEMO_MODE=true`. **Caveat:** GitHub disables scheduled workflows after
  60 days of repo inactivity — do not delete the pg_cron job because Actions
  "looks fine" while the repo is quiet.
- **Manual:** `cd backend && DATABASE_URL=… DEMO_MODE=true .venv/bin/python -m
  app.purge` (add `--dry-run` to preview, `--hours 48` to widen the window,
  `--force` to override the demo-mode refusal — exit code 2 = refused).
- **Endpoint:** `curl -X POST "$API/api/v1/admin/purge" -H
  "X-Purge-Secret: $PURGE_SECRET"` → 200 with purge counts; 403 if the
  secret is unset (fail-closed), mismatched, or demo mode is off.
- **What it touches:** non-seed reports whose `received_at` is older than
  24 h (tombstone redaction, photo bytes, cleanup queue). Seed reports and
  the SAMPLE flood layer are never touched; a second run is a no-op.
