# DECISIONS_AND_HISTORY.md — Crop Damage Evidence Companion
> **HANDOVER DOCUMENT 4 of 6.** Decision log: what was chosen, what was rejected, why —
> and which decisions are still open. The user is preparing for **interviews**; every
> decision here must be explainable in simple terms. Cross-refs:
> `PROJECT_MASTER_CONTEXT.md` (working rules), `ARCHITECTURE.md` (what the decisions built).

---

## 1. Locked product decisions (authoritative — from the Phase 2 prompt)

> ⚠️ These **supersede** the earlier recommendations recorded in `REPORT.md` §7. Where they
> differ, this file wins.

| ID | Decision | Rejected alternative | Why |
|---|---|---|---|
| **D1** | Freeze **payload AND photo set** at **Confirm & Send**. Retake/replace/remove any photo before confirm. **NO DELETE endpoint**; post-freeze retries use the fixed `photo_ids`. | (REPORT.md had recommended a pre-submit DELETE-photo endpoint) | Spec evolved: freeze at the Review Screen is simpler to reason about and to test; no server-side deletion surface at all in Phases 1–3 keeps the audit story clean (evidence apps must not look like they allow evidence removal). "Retake before send" covers the real farmer need. |
| **D2** | Local-disk photo storage now; **Supabase Storage at Phase 4**. `storage_key = reports/{report_id}/{photo_id}/{server_sha}.ext`. | Block deploy until Supabase Storage works | Deploying early finds integration bugs; Render free disks are ephemeral and the UI warns users; `storage.py` is a tiny interface so the Supabase driver is drop-in. Including photo_id AND sha in the key satisfies the spec's storage rule in one place. |
| **D3** | `UNIQUE(report_id, kind)` ⇒ **max 3 photos** (WIDE required, CLOSEUP/LANDMARK optional). | N-per-kind photo model | Spec-defined; schema is young; slot-based UI maps 1:1. |
| **D4** | `photos.captured_at` **nullable, never fabricated**. | Store file-selection time as "captured_at" | Selection time ≠ capture time (spec 6.7). Misleading data in an evidence app is worse than missing data. EXIF capture time arrives Phase 5 (`client_exif_captured_at` column already exists). |
| **CI-in-Phase-2** | GitHub Actions in Phase 2, running against **real PostGIS** (service container), plus SQLite suite and size budgets. | Keep CI for Phase 6 | The Gate 0 exercise proved dialect bugs hide without a real DB; CI should encode that immediately. |
| **docket_number** | `String(64)` | 60 (original) | Spec-level docket formats vary; 64 aligns with hash/uuid-style columns; migration 0002 does the ALTER (works on both dialects). |

**Pre-Phase-2 requirement flags** (raised with the user before coding, `REPORT.md` §5):
freeze-point contradiction (→D1), local-disk vs deploy-now (→D2), `photos.location?`
untyped (→`location_lat/lon` + `gps_accuracy_m` floats; revisit `geography(Point,4326)` at
Phase 5), future `intimated_at` (→ server UTC + ±15 min clock-skew grace), Phase-1 "listed"
vs officer-only GET (→ demo-only `/summary` with zero PII).

---

## 2. Key technical decisions (implementable detail)

| Decision | Alternative rejected | Reasoning |
|---|---|---|
| **Client-generated report/photo UUIDs** + `INSERT … ON CONFLICT (id) DO NOTHING` | Server-generated ids (read-modify-write or retry-with-idempotency-key) | Idempotent create with zero coordination; a lost response is just retried. |
| **insert → commit → read-back verify** (`db.insert_ignore`) | Branch on `cursor.rowcount` | **BUG-15**: psycopg3 returns `rowcount == -1` for `ON CONFLICT DO NOTHING`; branching rolled the session back and discarded the committed insert → 500 on every create on real PG. Never trust rowcount with ON CONFLICT. Also handles the lost-race identical-payload case gracefully (201-equivalent). |
| **`payload_hash` computed from the validated Pydantic model** (`model_dump(mode="json")` → normalise → sorted keys, fixed separators) | Hash raw request bytes | Semantic equality: `2026-12-01T10:00+05:30` == `04:30Z`; one edited name hashes differently → 409. Raw bytes fail both directions. Hash cleared on tombstone (derived from PII). |
| **UTC normalisation at schema boundary** (`domain.to_utc`, `ReceiptOut`/`IntimationReceiptOut`/`ReportSummary` validators) | Trust dialect to return tz-aware datetimes | **BUG-16**: SQLite returns naive datetimes → receipts serialised `…Z` vs `…` (breaks the "identical receipt" guarantee) and naive/aware `<` comparisons 500. |
| **Strict conflict order 404 → 403 → 410 → 422 → …** everywhere | Mixed orders per endpoint | Predictable; minimal existence leak; the sync client depends on the codes. |
| **`window_72h_status` computed live, never stored** | Store status at submit | A later intimation changes the answer; recomputation is pure (`domain.compute_72h_status`, injected clock) and mirrors client-side for offline preview (labelled "Based on device clock"). |
| **Receipt identity immutable; status recomputed** | Full receipt recomputed | Repeat submit must return byte-identical receipt (lost-response retry). |
| **Error bodies carry top-level `"code"`** (`SHA256_MISMATCH`, `MISSING_PHOTOS`, …) | Match on human-readable `detail` strings | Client logic must not break on wording changes; details stay human-readable. |
| **`FOR UPDATE` row locks** on photo/submit/intimation writes | Optimistic checks only | Two uploads racing the same `kind` slot must serialise on PG (no-op on SQLite — tests cover the behaviour with threads + the unique constraint + IntegrityError→409+file-cleanup as backstop). |
| **`VARCHAR+CHECK` enums (`native_enum=False`), `JSON().with_variant(JSONB, "postgresql")`** | Native PG enums | One test suite on SQLite (0.5s, no Docker) while prod gets JSONB; uppercase codes stay readable. |
| **Photo storage key embeds photo_id + server sha** | Content-addressed-only keys | Satisfies spec storage rule; per-photo retry isolation; server sha (not client-claimed) in the path. |
| **Sync: readiness gates over seq ordering** | Trust insertion order | Re-queued ops (recovery) get fresh, higher seq numbers; gates ("no pending create/photo/submit") are authoritative. Multi-pass flush (≤6 passes/report) lets recovery finish in one sync call. |
| **`MISSING_PHOTOS` = recovery; other 4xx = park** | Uniform retry-or-park | The missing-photo case is mechanically recoverable when the blob exists locally (spec names it); validation/token/conflict errors need a human. |
| **`SHA256_MISMATCH` is transient** (retry ≤3 total attempts, backoff) | Park immediately | Bytes can corrupt in transit; server rejects without state change so retry is safe. Exhausted retries park. |
| **Backoff = 2^attempts s, cap 60 s, + ≤500 ms jitter**; pure `backoffDelayMs(attempts, jitter)` | Global rate-limiting schedule | Per-op fairness; testable without timers (monotonic + bounded assertions). |
| **410 Gone = terminal local wipe** (draft + blobs + outbox rows + user notice) | Keep retrying or keep a tombstone locally | Spec: deleted reports must not be resurrected client-side; nothing left to leak on a shared device. |
| **"Synced" ⇔ receipt present AND zero pending ops**; blobs never dropped before receipt | Mark synced on submit request | The app must never claim server possession before proof (BUG-7, BUG-12 history). |
| **Web Locks with typeof-guard + in-memory fallback**; server idempotency is the real guard | Full leader-election | Simple, explainable; double-flush is harmless anyway because every request is idempotent. |
| **`navigator.locks` typeof-guard** | Assume presence | Non-secure contexts / some browsers lack it (and tests run in Node). |
| **Vitest fakes ONLY `Date`** (`useFakeTimers({toFake:["Date"]})`) | Fake all timers | Fake timers + fake-indexeddb = hangs (known trap). |
| **`legacy-peer-deps=true` in `frontend/.npmrc`** | Upgrade/downgrade npm | npm 10.8.2 arborist crashes (`edgesOut`) walking vitest's optional `@vitest/browser-*` peer set; the flag makes local + CI identical. |
| **Node 22 (`.nvmrc`)** | Stay on 20.19 | vitest 5's error reporter uses `Map.groupBy` (Node ≥21); Node 22 is LTS. `engines` still ">=20.19.0". |
| **Root-less Postgres via micromamba (conda-forge PG 17.6 + PostGIS 3.5)** | Docker (no Docker in sandbox), apt (no root) | Working path that proved Gate 0 against a real database. CI uses the `postgis/postgis:16-3.4` container instead (GitHub runners have Docker). |
| **DATABASE_URL env var wins in alembic/env.py; TEST_DATABASE_URL switches test backend** | Hard-coded URLs | Same code runs in sandbox (port 5433, trust auth), CI (service container), and prod (Supabase pooler). |
| **D7 — precache budget 500 → 650 KiB** (`scripts/check-budgets.mjs`) | Keep the 500 KiB cap and drop the subset fonts | Phase 3 adds 4 subset woff2 files (~157 KB raw ≈ 153 KiB) plus the i18n catalogs and new components: measured precache **417.58 → 614.26 KiB** (13 → 17 files, +196.68 KiB). 650 KiB keeps ~36 KiB headroom; the 150 kB gzip JS budget is untouched (119.49 kB measured). Fonts stay because native-script text offline is the whole point of Phase 3 (missing digits/`₹` render as tofu otherwise). |

## 3. Known technical trade-offs (accepted consciously)

- **Render free tier**: 15-min sleep + **ephemeral disk** ⇒ photos vanish on redeploy /
  spin-down. Accepted for demo until Phase 4's Supabase Storage. The UI/README warn users.
- **No backups on Supabase free**; projects pause after ~7 days inactivity (a DB request
  every few days keeps them alive; GitHub scheduled keep-alives disable after 60 days —
  fragile). Supavisor pooler required (IPv6-only direct connections).
- **SQLite vs PG divergence risk** — mitigated, not eliminated: every test runs on both,
  and the CI matrix includes real PostGIS. BUG-15/16 are proof the policy works.
- **Receipt identity vs live status** — the receipt's `window_72h_status` can differ
  between the original response and later GETs (by design; recomputed live).
- **Token model** — per-report upload tokens are single-capability secrets, not sessions.
  Fine for Phases 1–3; officer access (Phase 4) is a separate JWT surface.
- **fake-indexeddb ≠ real IndexedDB** — concurrency/quota behaviour on devices is only
  approximated in tests.

## 4. Pending / undecided (carry forward)

| # | Open question | Timing | Notes |
|---|---|---|---|
| D5 | "33% crop loss → input subsidy" rule text needs an official Odisha source | before release | Keep `last_checked` discipline; do not publish unverified rule text. |
| D6 | Demo purge job mechanism: GitHub Actions cron (free but disables after 60d inactivity) vs Supabase pg_cron vs paid Render cron ($1/mo) | Phase 6 | Spike pg_cron first. |
| — | Geo modelling: keep float lat/lon or move to `geography(Point,4326)` | Phase 5 | Depends on flood-layer needs. |
| — | Sentinel-1 flood data feasibility (time-boxed 2–3 h spike) vs synthetic SAMPLE DATA | Phase 5 | Synthetic is the committed fallback. |
| — | `imagehash==4.3.1` pin verification | Phase 5 | Version not yet confirmed against PyPI at handover (requirements.txt notes this explicitly). |
| — | Native speaker review of ALL HI/OR strings | before release | Standing user rule; Phase 3 shipped 183 keys/locales with `__meta__.status = NEEDS NATIVE SPEAKER REVIEW` + `last_checked: 2026-12-16` in each catalog. |
| — | Consent v2 exact text | before release | Phase 3 shipped the scrollable notice + checkbox gate + version `2026-12-16.2`; the legal/domain wording itself still needs review. |
| — | Whether the interviewer/user wants `git init` | immediate | No repo exists at all (see IMPLEMENTATION_STATUS §6). |

## 5. Phase 4 decisions (D8–D16, 2026-12-16/17)

| # | Decision | Alternative rejected | Reasoning |
|---|---|---|---|
| D8 | **Masking (user-confirmed):** list masks phones for EVERYONE; detail unmasked for full `OFFICER`; DEMO non-seed masks name/phone (+ insurance/docket in detail), seed rows full | Scope line "no masking for OFFICER" for lists | Guardrail text is explicit ("lists masked phones, detail unmasked"); flagged the contradiction, user chose the guardrail reading (2026-12-17) |
| D9 | `DEMO_OFFICER` **may** `PATCH /reports/{id}/status` | Make status OFFICER-only | Restriction list (DELETE/CSV/masking) is exhaustive; reviewers need the workflow on synthetic data |
| D10 | Audit chain ordered by **`seq` incremented under the parent-row `FOR UPDATE` lock**, replay `ORDER BY seq ASC` | `(created_at, id)` ordering | Same-ms writes + random UUIDv4 reorder the chain; lock + counter is the only total order that cannot fork |
| D11 | Tombstone gate order **auth → 404 → 410**; present-but-invalid JWT = 401 with **no fallback** to `X-Upload-Token`; `upload_token_hash` is never nulled | Null the token hash too / fall back to token auth | Farmer retry must authenticate and then see 410 (hiding the deletion behind 403 is worse); a broken JWT must not degrade into farmer auth |
| D12 | Migration **`0004` drops NOT NULL** on `payload_hash/farmer_name/phone/village` | Assume 0001 columns were nullable (plan text) | They were NOT NULL — the redaction UPDATE would fail on Postgres; `upload_token_hash` deliberately stays NOT NULL |
| D13 | CSV sanitizer runs **before** `csv.writer`, prefixing `'` when the cell (or its lstrip form) starts with `= + - @ \t \r`; applied to every cell | Post-quote inspection / only user columns | Injection defense belongs before quoting; greppable in one helper, cost≈ 0 |
| D14 | Officer + map code isolated from the farmer budget **four ways**: App-level lazy route, shell-level lazy map (`React.lazy`+`Suspense` inside `OfficerShell`), Workbox `globIgnores` (Officer*/leaflet*), `NetworkOnly` tiles | One bundle / runtime-only checks | Keeps main ≤150 kB gzip and precache ≤650 KiB **and** keeps officer/map code out of the farmer's offline shell entirely; verified by `grep -cE "Officer\|leaflet" dist/sw.js` = 0 |
| D15 | Storage files deleted **after** the tombstone commit; failures → `storage_cleanup_queue` + explicit `db.commit()`; `retry_storage_cleanup` unit-tested | Delete files inside the transaction / silent best-effort | Files aren't transactional; a crash mid-loop must leave a durable work list (cron consumer = Phase 6) |
| D16 | Supabase `create_signed_url` = `POST …/object/sign/…` with camelCase `{"expiresIn"}`, absolute-URL assembly, **no public-URL fallback** (`StorageError` → 502) | Public bucket URLs / snake_case body | Private bucket + short-lived signed URLs only; a malformed sign response is an error, never a permission grant |

Trade-off added to §3: **in-memory sliding-window rate limiter** is single-process
(correct for the Render free-tier demo, wrong behind multiple workers — revisit if the
deployment ever scales out).


## 6. Phase 5 decisions (D17–D24, 2026-12-18)

| # | Decision | Alternative rejected | Reasoning |
|---|---|---|---|
| D17 | **Flood geom = `geography(MULTIPOLYGON,4326)` + plain-column GiST index in model AND migration (spike F3)** | F1 model expression index (SQLite rejects `::`); F2 migration-only expression index (`alembic check`: "Detected removed index") | Executed F1→F2→F3 in the user-authorized order; F3 keeps `alembic check` green with identical `ST_DWithin`/`ST_Intersects` semantics — geography needs no `::geography` casts at all |
| D18 | **`GeoMultiPolygon` TypeDecorator** (TEXT on SQLite, geography on PG; column never ORM-accessed) | geoalchemy2 `Geometry` directly / SpatiaLite dependency | geoalchemy2's global DDL hooks call SpatiaLite's `RecoverGeometryColumn` on ANY SQLite dialect → `create_all` (the whole test suite) crashes; the decorator presents Text so hooks skip it, geography so reflection matches |
| D19 | **dHash with pure Pillow; drop the `phash` placeholder in `0005`** | `imagehash==4.3.1` pin (carries numpy+scipy+PyWavelets ≈ 100+ MB) | dHash is 10 lines of Pillow; imagehash's FFT/wavelet machinery is unused; one hash column, one meaning (resolves the open "imagehash pin verification" item: **dropped**) |
| D20 | **EXIF timezone: 0x9011 OffsetTimeOriginal → 0x9010 OffsetTime → device-tz `DEVICE_ASSUMED` → else null**; upload form fields untouched (caveat lives in UI advisory copy) | Assume UTC; add a per-photo tz upload field | User fix P5-5.1 (0x8828 is OECF, not an offset) + P5-5.5 (keep sync/upload contract untouched); EXIF absent → `captured_at` stays null — device clock never fabricates a time (D4) |
| D21 | **Trust split: time+district stored at upload; cross-photo+duplicates computed at detail read; list badge counts only per-photo stored flags (EXIF_MISSING never counted); DEMO duplicate matches get `report_id: null, masked: true`** | Compute everything at read; count EXIF-missing; show demo the matched report id | Upload already holds report context (no extra queries); read-time keeps duplicates correct as reports arrive/tombstone; EXIF-missing would badge every budget phone; matched report ids reveal other farmers' reports to demo |
| D22 | **`flood_signal` computed ONLY on first submit; precedence `NO_FLOOD_LAYER` > `NO_GPS` > INSIDE > NEAR > OUTSIDE; idempotent runtime seed `ensure_sample_zones` (active + zones endpoints) with a frozen polygon copy in `0005`** | Recompute per submit; `NO_GPS` first; seed only in migration | User fix P5-5.3: retries must never rewrite a historical receipt; layer absence must not masquerade as "no GPS"; create_all databases (tests) never run migrations, and migrations must not import evolving app code |
| D23 | **Zones endpoint = `require_officer` (DEMO may read the SAMPLE layer); `/events/active` stub shape kept verbatim (phase-1 contract), note updated to point at the new endpoint** | `require_full_officer`; fill the stub with features | User decision #5: the overlay is synthetic data everyone may inspect; the active-events response shape has its own tests and callers |
| D24 | **EXPLAIN proof: seed 2000 zones + `ANALYZE`, no `enable_seqscan` hacks** | `SET enable_seqscan=off` alone (user's other option) | Observed: even with seqscan off the planner preferred the `event_id` btree on a 5-row table — the index was never exercised; a realistically large table makes GiST win naturally, which is the honest proof |

Resolved from §4 pending list: Sentinel-1 spike → **synthetic SAMPLE committed**
(schema/source column ready for a real import, `is_sample=False`); photo
lat/lon geo modelling → **stays float** (spec), flood layer uses geography
separately.

## 7. Phase 6 decisions (D25–D28, 2026-12-18)

| # | Decision | Alternative rejected | Reasoning |
|---|---|---|---|
| D25 | **Demo purge scheduling (D6 closure): Supabase `pg_cron` + `pg_net.http_post` → `POST /api/v1/admin/purge` daily 17:30 UTC as PRIMARY (`deploy/purge_cron.sql`); GitHub Actions (`purge.yml`) as FALLBACK only; redaction itself always runs in app code via `purge_expired_demo_data()` / `redact_report_tx()`** | (a) GH Actions as primary; (b) doing the redaction in SQL under pg_cron | (a) GitHub disables scheduled workflows after **60 days of repo inactivity** - a quiet repo silently stops purging; pg_cron lives in the database, costs $0 on the free tier, and its endpoint is idempotent + fail-closed (`X-Purge-Secret` via `hmac.compare_digest`, 403 while `PURGE_SECRET` unset). (b) SQL redaction would duplicate the Phase 4B one-transaction tombstone (parent-row lock, audit `seq`, storage-cleanup enqueue) and cannot delete storage bytes. **Age column verified: `reports.received_at`** (the table has no `created_at`); candidates = `is_seed=false AND deleted_at IS NULL AND received_at <= now()-24h`, re-locked with `SELECT … FOR UPDATE` inside `redact_report_tx()` and skipped if `deleted_at` became non-NULL (concurrent delete). CLI `python -m app.purge` exits 2 outside `DEMO_MODE` unless `--force`, so the fallback workflow fails loudly instead of touching production. |
| D26 | **Demo activation = `?demo=1` URL flag ALONE** (toolbar renders only with the flag; `VITE_DEMO_MODE` build flag only controls the officer demo-login button) + `globIgnores: **/Demo*` keeps the toolbar chunk out of the precache and out of `grep -cE "Officer\|leaflet\|Demo" dist/sw.js` + lazy chunks degrade to `<></>` on import failure instead of crashing React | Toolbar always-on in demo builds / toolbar chunk precached | The farmer bundle must never carry demo controls (zero shipped bytes for the toolbar until asked for), and the SW filename grep must stay 0. Excluding the chunk means an offline reload with `?demo=1` cannot fetch it - the `React.lazy(...).catch()` fallback in `App.tsx` renders nothing for that subtree while the rest of the app keeps working (same guard applied to `OfficerShell`). |
| D27 | **Sync auto-wake layer**: `online` event → `runSync({ignoreBackoff:true})` (pending `nextAttemptAt` gates reset at flush start - offline-failed drafts flush immediately on reconnect), `visibilitychange` → plain `runSync()`, one shared timer from `pendingWakeDelayMs()`; the no-Web-Locks fallback serializes runs on a tail promise so a wake that lands mid-run is never dropped | Keep `if (running) return`; poll-only wake; reset backoff for 503 retries | User fix #1: reconnect must flush at once while ordinary 503s keep normal backoff. Web Locks already queue correctly in browsers; the in-memory fallback used to *discard* the online wake when it collided with a boot-time flush (caught by the E2E-adjacent Vitest wake test) - the tail promise matches Web Locks semantics. |
| D28 | **Playwright E2E runs on a fresh SQLite file (`/tmp/crop-e2e.db`, migrated by `alembic upgrade head` + seeded by `ensure_sample_zones()` in the webServer command); migrations made SQLite-portable** (dialect-guarded `CREATE EXTENSION`, `batch_alter_table` in 0002/0004, `Geography(...).with_variant(Text,"sqlite")`, PG-only SAMPLE seed guard) | E2E against the PostGIS service; `Base.metadata.create_all` bootstrap | No schema changes in Phase 6, and the E2E job then needs no PostGIS container (CI `e2e` job = setup-node + setup-python + pip + chromium only). The PG path is byte-identical: fresh-DB upgrade, `alembic check`, and downgrade→upgrade roundtrip all stay green on PostGIS; SQLite roundtrip verified separately. Runtime `ensure_sample_zones` covers the zone seed the migration deliberately skips on SQLite (PostGIS functions). |
