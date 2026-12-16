# DEVELOPMENT_ROADMAP.md — Crop Damage Evidence Companion
> **HANDOVER DOCUMENT 5 of 6.** Development history (what was planned vs what happened),
> debugging war stories, and the forward roadmap with dependencies and risks.
> Cross-refs: `IMPLEMENTATION_STATUS.md` (current state), `DECISIONS_AND_HISTORY.md` (why).

---

## 1. Development history

### Phase 0 — research & planning (before any code)
- Web research verified the domain: 72h intimation window (helpline 14447 / insurer /
  bank / agri office), paddy inundation restored as localised-calamity add-on for Kharif
  2026, Odisha enrolment dates. **The spec's domain claims checked out** (recorded in
  `PROJECT_MASTER_CONTEXT.md` §1).
- Library/limit research (all verified Dec 2026, details in README + DECISIONS doc):
  FastAPI 0.162, SQLAlchemy 2.0.59 (2.1.x exists but GeoAlchemy2-compatible 2.0.x chosen),
  Alembic 1.20.1, GeoAlchemy2 0.20, psycopg 3.3.8, Pillow 13 (needs Python ≥3.11 → 3.13),
  Vite 8.4.2, vite-plugin-pwa 2.0.0 (Node ≥20.19), React 19, Dexie 4, Tailwind 4;
  Supabase/Render/Vercel free-tier limits mapped (Supavisor pooler, ephemeral disks…).
- Six-phase plan + never-cut requirements agreed. Working rules fixed (see
  `PROJECT_MASTER_CONTEXT.md` §4).

### Phase 1 — thin slice (COMPLETE)
Plan: monorepo + migrations + one form + one photo offline→sync→list. What actually
happened: full deliverable as planned, plus an **audit pass** that found 13 bugs
(BUG-1..13) — several were real 500s waiting to happen (ON CONFLICT misuse in Alembic
seeds, IntegrityError on concurrent uploads, decompression bombs). All fixed with
regression tests; 12/12 passing. REPORT.md written as the phase deliverable with the
requirement flags and the pre-Phase-2 decision table (D1–D6).

### Gate 0 — real PostGIS (COMPLETE; the pivotal exercise)
The sandbox has **no Docker and no root**. After dead ends (apt → permission denied;
`sudo -n` → password required) the working path was **micromamba + conda-forge
PostgreSQL 17.6 + PostGIS 3.5**, root-less, cluster at `/home/user/pgdata`, port 5433.
Applying the Phase-1 migrations to a real database immediately produced two new bugs
(BUG-14 index drift via `alembic check`; **BUG-15 P0: every report create would 500 on
production Postgres** — invisible on SQLite). Both fixed; dual-backend test fixtures
(`conftest.py` with `TEST_DATABASE_URL`) made permanent.

### Phase 2 — PostGIS gate, sync reliability, receipts & CI (COMPLETE, stopped at acceptance)
Built exactly to the Phase 2 prompt: domain 72h function, migration 0002, submit +
intimation endpoints, photo immutability + structured error codes, receipts with
byte-stable serialisation (BUG-16 found and fixed here), full test matrix (23 backend),
frontend sync hardening + 3-photo freeze UX + IntimationForm, 17 Vitest tests, CI
workflow, budget gate, deploy smoke script. Two tooling incidents absorbed (npm arborist
crash → `.npmrc`; vitest/Node Map.groupBy → `.nvmrc` 22).
**Where development stopped:** after delivering the Phase 2 summary with exact commands +
verification checklist, **awaiting the user's confirmation** (working rule 5). The handover
request arrived instead of the confirmation — so the acceptance gate and the two
interview questions (working rule 6) are still owed.

### Change log of requirements/architecture along the way
- Freeze semantics: from "editable until first upload attempt" (ambiguous spec) →
  **Confirm & Send freeze** with pre-confirm retake/replace/remove (locked D1; note the
  DELETE-endpoint recommendation from REPORT.md §7 was explicitly dropped).
- CI pulled from Phase 6 into Phase 2, upgraded to run against real PostGIS.
- Photo model: confirmed max 3 with WIDE required (D3).
- `.nvmrc` 20.19 → 22 (tooling, not app).

---

## 2. Debugging war stories (preserve these — interview material)

1. **BUG-15 (P0, the prize catch):** SQLite reported real rowcounts for
   `INSERT … ON CONFLICT DO NOTHING`; psycopg3 reports `-1`. The "row already exists"
   branch rolled the session back — discarding the *successful* insert → 500 on **every**
   report create on real Postgres, 12/12 green on SQLite. Fix: insert → commit →
   read-back verify. Lesson: **never branch on rowcount with ON CONFLICT**; a Gate 0
   against the real dialect is non-negotiable.
2. **BUG-16 (P1):** "Byte-identical receipt on retry" test failed on SQLite only —
   the same timestamp serialised `…Z` (from Python) vs `…` (after SQLite round-trip).
   Naive-vs-aware datetimes also 500ed intimation comparisons. Fix: UTC normalisation at
   the schema boundary (`to_utc` + validators).
3. **BUG-1 (P0):** Alembic's `op.execute()` takes `execution_options` keyword-only;
   the seed migration passed params positionally → `upgrade head` would die after creating
   tables. Caught by source inspection before first run.
4. **BUG-6 (P2):** photo PUTs racing ahead of their report create → 404 → parked forever.
   Fix became the Phase 2 **readiness-gate** design (gates > seq ordering).
5. **fake-indexeddb hang:** faking *all* timers in Vitest hangs IndexedDB. Solution:
   `useFakeTimers({toFake:["Date"]})` only.
6. **npm arborist `edgesOut` crash:** deterministic on `npm i -D vitest` (deep optional
   peer walk bug in npm 10.8.2). `legacy-peer-deps=true` in `frontend/.npmrc`.
7. **Vitest reporter crash on Node 20:** `Map.groupBy` missing → ugly failure output and
   masked diagnostics. `.nvmrc` → 22.
8. **`export VAR` in sandbox bash persists across the whole call** — a "SQLite rerun"
   silently ran against PG once; use `unset` or separate calls.

---

## 3. Forward roadmap (priority order)

### IMMEDIATE (before any Phase 3 code)
1. **User confirms Phase 2** (or gives feedback) → **ask the two interview questions**
   about Phase 2 work (working rule 6 — still owed; suggest topics: the BUG-15
   rowcount story + why dual-backend testing; the freeze/receipt design and why retry
   returns an identical receipt).
2. Optionally `git init` + first commit (no version control exists).
3. Optionally run CI on a real repo (first green run = closes the 🟡 CI item) and the
   deploy smoke with real URLs (Gate 0.3).

### Phase 3 — Farmer experience (next implementation phase; ~5–6 senior days)
Order matters:
1. **Native-speaker review of HI/OR strings** (blocking for anything public-facing;
   all strings are currently machine-translated and flagged).
2. Subset Odia+Devanagari **woff2 fonts** + Workbox precache (watch the 500 KiB budget!).
3. Full **72-hour guidance UI** + helpline 14447 + intimation guidance text (extends the
   minimal Phase-2 IntimationForm).
4. **Consent v2** (versioned, reviewable text).
5. **Device wipe** — "Delete my data from this device"; must offer **server-delete first**
   (but there is NO DELETE endpoint by design D1 — the spec's wording here needs care:
   device wipe deletes local drafts/blobs; server-side tombstone delete is Phase 4 officer
   scope. Flag to the user if the spec contradicts itself again.)
6. **Evidence Packet** (print CSS, selected language + English, honest
   "not yet received by server" state until receipt exists).

### Phase 4 — Officer + privacy (~7–9 days)
Officer JWT → `GET /reports` (paginated/filters/detail/review) → map (react-leaflet) →
tombstone delete (null PII **and** payload_hash; photo file cleanup + retry list;
`REPORT_REDACTED` audit) → audit hash chain (row locks, no PII in details) → CSV export
(injection guards) → masked phones → Supabase Storage driver + signed URLs → rate limits.
**Dependencies:** Supabase project + pooler URL; D5 rule text for officer-facing claims.

### Phase 5 — Trust + flood (~6–8 days)
EXIF DateTimeOriginal/GPS extraction **before** compression → trust flags (time, GPS,
cross-photo distance — **never auto-reject**) → dHash duplicate scan (time-boxed;
`imagehash` pin needs verification) → capture-source honesty UI → flood layer
(Sentinel-1 spike time-boxed 2–3 h; committed fallback = synthetic polygons + SAMPLE DATA
badge) → `ST_SimplifyPreserveTopology` (**degrees**!) + GiST on `(geom::geography)` +
`EXPLAIN` proof → `flood_signal` at submit (report's **own** event; never count OUTSIDE
against a farmer).
**Dependencies:** Phase 4 map view; `geography(Point)` decision (DECISIONS §4).

### Phase 6 — Demo + polish (~4–5 days)
Demo mode tooling (health pill, simulated offline, injected 503, duplicate-resend demo
including the mutated-payload 409, sync log) → Playwright offline→online E2E →
airplane-mode tests on real Android + iOS → demo purge job (**D6 undecided** — spike
pg_cron) → README finalized (diagram + measured numbers only).
**CI + budgets already done in Phase 2.**

### If time runs short
Cut order: CSV export → audit chain → dHash → flood layer.
**Never cut:** offline reliability, idempotency, privacy + consent, "not an official
report" warning.

---

## 4. Risks & special attention areas

| Risk | Why it matters | Mitigation |
|---|---|---|
| Dialect divergence (SQLite vs PG) | BUG-15/16 class — silent prod 500s | Dual-backend tests **and** CI-vs-PostGIS are mandatory forever |
| Render free-tier sleep + ephemeral disk | Photos vanish on redeploy; 1-min cold starts; 750 h/month cap | Demo banner honesty now; Supabase Storage at P4; UptimeRobot |
| Supabase free pause + IPv6-only direct DB | Deploys "work then stop"; CI/Render can't connect | Supavisor pooler (session :5432), periodic pings documented in README |
| Budget regressions | Fonts (Phase 3) + Leaflet (P4) can blow the 500 KiB precache | `check-budgets.mjs` is CI-enforced; subset fonts; lazy-load Leaflet |
| Untranslated HI/OR | Public-facing risk | Native-speaker review is the first Phase 3 task |
| Shared-device privacy | Farmers share phones | Device wipe (P3), tombstone (P4), tokens hashed, summary zero-PII |
| The "device wipe vs no DELETE endpoint" wording | Spec tension (working rule 8) | Raise with the user before implementing Phase 3 item 5 |
| ~~No version control~~ **RESOLVED**: user pushed to GitHub on 2026-12-10 | Backup now exists | Next agent: check first CI run; commit the tiny docs-amendment delta when convenient |

---

## 5. The exact point where development stopped

End of the **Phase 2 delivery message**: full summary, the six-item verification
checklist (items 1–4 verified in-sandbox: Gate 0 round trip, 23/23 both backends,
17/17 Vitest, budgets; items 5–7 pending user: CI first run, manual offline flow,
deploy smoke), and **"Stopping here as agreed. Once you confirm Phase 2, I'll ask you the
two interview questions."** The next event was the handover request. **No Phase 3 code
exists or has been started.**
