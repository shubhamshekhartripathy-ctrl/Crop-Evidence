# PROJECT_MASTER_CONTEXT.md — Crop Damage Evidence Companion
> **HANDOVER DOCUMENT 1 of 6.** Read this first. Written 2026-12-10 (Asia/Calcutta) at the
> end of the Phase 2 build. Every claim here was re-verified against the live workspace
> unless explicitly labelled UNVERIFIED or PLANNED. Companion docs:
> `ARCHITECTURE.md`, `IMPLEMENTATION_STATUS.md`, `DECISIONS_AND_HISTORY.md`,
> `DEVELOPMENT_ROADMAP.md`, `SETUP_AND_EXECUTION.md`. Longer narrative lives in
> `REPORT.md` (Phase 1 status + Phase 2 addendum) and `README.md` (product + deploy notes).

---

## 1. What this project is

**Working name:** Crop Damage Evidence Companion (repo/package name: `crop-evidence` /
`crop-evidence-pwa`). A **trilingual (English / Hindi / Odia) offline-first PWA** that lets a
farmer — or a helper filing on their behalf — capture and submit **evidentiary proof of
crop damage** for **PMFBY (Pradhan Mantri Fasal Bima Yojana)** claims and **uninsured-relief
claims** in Odisha, India.

**Problem statement.** Crop-loss relief in India has a hard **72-hour intimation window**
(loss must be reported to the insurer / helpline 14447 / bank / agriculture office within
72 hours of damage). Farmers in rural Odisha work with poor connectivity, shared low-end
Android phones, and no reliable way to attach **timestamped, tamper-evident photos** to a
report. The app is a *companion* — it creates and stores evidence and receipts; it is
**NOT** an official claims channel and must always say so ("not an official report"
disclaimer is a never-cut requirement).

**Target users**
1. **Farmers** (primary) — capture 1–3 photos + damage details offline, submit when online,
   keep a server receipt as proof of timely reporting.
2. **Helpers / village agents** — file on a farmer's behalf (`filed_by_helper` flag; consent flow).
3. **Insurance/agriculture officers** (Phase 4, PLANNED) — read-only review dashboard.

**Core use cases**
- Fill a damage report form offline (fields validated on device), attach photos
  (WIDE required; CLOSEUP, LANDMARK optional — max 3), save as local draft.
- Confirm & send when connectivity allows; app retries automatically and shows an honest
  "not yet received by server" state until a **server receipt** arrives.
- Record an **official intimation** (docket number + time of reporting via 14447/insurer/
  bank/agri office) so the 72-hour window can be evidenced.
- View the sent-report list with a computed 72h window status.

**Key verified domain facts** (researched via web, 2026-12): 72h intimation confirmed across
PMFBY channels (Crop Insurance app, KRPH helpline 14447, insurer, bank, agri office);
**paddy inundation** was excluded from localised perils in 2018 and **restored as a 5th
add-on cover under localised calamity for Kharif 2026** (state must notify at tender;
Bihar/Assam/coastal Odisha notified for Kharif 2026) — the project spec's claim was
verified accurate. Localised calamity = hailstorm, landslide, inundation, cloudburst,
natural fire (individual assessment). Odisha Kharif 2026 enrolment extended to 15 Aug 2026.

---

## 2. Objectives and functional requirements (by phase)

The spec is phase-gated. **Phases 1 and 2 are COMPLETE and TESTED.** Phases 3–6 are
PLANNED (detail in `DEVELOPMENT_ROADMAP.md`).

| Phase | Scope | Status |
|---|---|---|
| 1 | Thin slice: monorepo, PostGIS+Alembic, one form + one photo saved offline → synced → listed; demo banner; upload limit | ✅ DONE |
| 2 | PostGIS gate, submit + receipts, 72h computed state, per-photo resume, 3-photo freeze at Confirm & Send, intimation recorder, sync hardening (403/409/410/422 semantics), CI vs real PostGIS | ✅ DONE |
| 3 | Farmer experience: native-speaker HI/OR review, subset fonts + precache, full 72h guidance UI + helpline, consent v2, device wipe ("Delete my data"), Evidence Packet (print) | ⬜ PLANNED |
| 4 | Officer dashboard + privacy: officer JWT, filters/map/review, tombstone delete (null PII + payload_hash), audit hash chain, CSV export, Supabase Storage driver + signed URLs | ⬜ PLANNED |
| 5 | Trust signals + flood layer: dHash duplicate scan, EXIF time/GPS flags (never auto-reject), capture-source honesty UI, flood layer (Sentinel-1 or synthetic SAMPLE DATA), geo indexes | ⬜ PLANNED |
| 6 | Demo mode polish, Playwright offline→online E2E, airplane-mode device tests, demo purge job, README final | ⬜ PLANNED (CI moved to Phase 2 already) |

**Never-cut requirements** (any phase): offline reliability, idempotency, privacy +
consent, the "not an official report" warning.
**Cut order if short of time:** CSV export → audit chain → dHash → flood layer.
**Out of scope forever:** AI damage detection, SMS/WhatsApp, farmer accounts, blockchain,
direct government integration.

---

## 3. Non-functional requirements & constraints

- **Offline-first**: every write is local-first (IndexedDB) with an outbox that syncs later.
  Nothing is ever called "Synced" before the server receipt; photo blobs are never dropped
  before a receipt exists.
- **Idempotency everywhere**: client-generated UUIDs + `INSERT … ON CONFLICT DO NOTHING`;
  every request is safely retryable after a lost response; repeat submit with the frozen
  photo set returns a **byte-identical receipt**.
- **Budgets (CI-enforced)**: main JS entry ≤ **150 kB gzip** (measured 111.81 kB);
  Workbox precache ≤ **500 KiB** (measured 417.58 KiB, 13 files).
- **Privacy**: `/api/v1/reports/summary` carries **zero PII**; demo mode guard; consent
  versioning; upload tokens are per-report high-entropy secrets sent only in headers,
  stored only as SHA-256 hashes server-side.
- **Free-tier deployment** (verified Dec 2026): Render free web services sleep after 15 min
  idle (~1 min cold start, 750 instance-hours/month/workspace, **ephemeral filesystem**);
  Supabase free = 2 projects, 500 MB DB, 1 GB storage, pauses after ~7 days inactivity,
  direct DB connections IPv6-only → must use **Supavisor pooler** (session :5432 for
  Alembic, transaction :6543 for app); Vercel Hobby fine for the static PWA. Render cron
  is NOT free → demo purge job mechanism still undecided (decision D6).
- **Trilingual**: EN/HI/OR strings in `frontend/src/i18n/*.json`. **All Hindi and Odia
  strings must be marked NEEDS NATIVE SPEAKER REVIEW** — this is a standing user rule and
  the strings have NOT been reviewed by a native speaker yet (Phase 3 item).
- **Hardware target**: low-end Android, shared devices, spotty 2G/3G; graceful IndexedDB
  quota errors; screen-reader labels (WCAG 4.1.2).

---

## 4. Working rules imposed by the user (STANDING — obey in every session)

1. **One phase at a time.** Do not build Phase 3/4 features while a phase is open.
2. **Before writing code**, explain which files will be created/changed and the key design
   decisions; get user agreement (the Phase 2 prompt additionally required presenting the
   Gate 0 commands + file/design plan first — done).
3. **Check current library versions and free-tier limits** before committing to them.
4. Deliver **clear code, exact commands, and a verification checklist**.
5. **Stop and wait** for the user's confirmation at the end of a phase.
6. **After the user confirms a phase, ask two realistic interview questions** about what was
   built (the project is interview-prep oriented: the user must be able to explain every
   design decision in an interview). ⚠️ **Phase 2 confirmation has NOT happened yet** — the
   handover interrupted it. The next agent must still perform this step.
7. Mark all Hindi/Odia strings **NEEDS NATIVE SPEAKER REVIEW**.
8. If a requirement is wrong/contradictory, **say so before coding around it** (see the
   requirement flags in `REPORT.md` §5).
9. Prefer **simple, explainable code**.

**STRICT SCOPE LOCKS from the Phase 2 prompt (authoritative, supersede REPORT.md §7
recommendations):**
- **D1**: freeze payload AND photo set at **Confirm & Send**; retake/replace/remove allowed
  before confirm; **NO DELETE endpoint** (post-freeze retries use the fixed `photo_ids`).
- **D2**: local-disk photo storage now; Supabase Storage at Phase 4.
- **D3**: `UNIQUE(report_id, kind)` ⇒ max 3 photos (WIDE required, CLOSEUP/LANDMARK optional).
- **D4**: `photos.captured_at` nullable — **never fabricate capture time**.
- **CI belongs to Phase 2** and runs against **real PostGIS** (not SQLite-only).

---

## 5. Where things stand in one paragraph

Phase 1 (thin slice) and Phase 2 (PostGIS gate, sync reliability, receipts & CI) are
**built, tested and verified**: 23/23 backend tests pass on both SQLite and **real
PostGIS 3.5/PG 17.6**, 17/17 Vitest tests pass, production build is clean, size budgets
pass, migrations round-trip on real Postgres with `alembic check` clean. Three serious
bugs were found and fixed by the Gate 0 process alone (BUG-14/15/16 — see
`IMPLEMENTATION_STATUS.md`). The project is **stopped at the Phase 2 acceptance gate**,
awaiting user confirmation (and the two interview questions per working rule 6). Next
implementation work is **Phase 3 — Farmer experience**. **Update 2026-12-10, after
handover:** the user pushed the project to **GitHub** themselves (repo URL not recorded
here — get it from the user or `git remote -v`). Version control now exists; the GitHub
copy of these docs may still carry the older "no git repo" wording — ignore it.
