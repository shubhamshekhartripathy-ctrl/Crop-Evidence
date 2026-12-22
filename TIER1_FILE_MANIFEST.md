# Tier 1 file manifest

Single delta against `620a018`. Includes the UI-polish files, because that
commit is not on `origin/main`. Do not also apply `delta-ui-polish.zip`.

## Added

| Path | Purpose |
|---|---|
| `backend/app/seed_demo.py` | Six-report demo seeder |
| `backend/tests/test_seed_demo.py` | SQLite and PostGIS seeder tests |
| `frontend/src/components/landing/LandingPage.tsx` | Lazy landing page |
| `frontend/src/components/landing/landingStrings.ts` | Landing copy, including former `guide.*` steps |
| `frontend/src/components/shell/TopNav.tsx` | Sticky product nav |
| `frontend/src/components/shell/SiteFooter.tsx` | One-line report footer |
| `frontend/src/components/shell/ToastHost.tsx` | Toast host + sync-complete toast |
| `frontend/src/components/webcam/WebcamModal.tsx` | Desktop webcam capture |
| `frontend/src/components/webcam/WebcamModal.test.tsx` | Permission fallback + track `stop()` |
| `frontend/src/components/StatusPill.test.tsx` | Offline-empty pill |
| `frontend/src/lib/shareText.ts` | PII-free receipt summary |
| `frontend/src/lib/shareText.test.ts` | PII exclusion |
| `frontend/src/lib/toast.ts` | Toast bus |
| `frontend/src/lib/router.test.ts` | Path table |
| `frontend/e2e/landing.spec.ts` | Landing routing + chunk fallback |
| `TIER1_BUILD_REPORT.md` | This build's report |
| `TIER1_FILE_MANIFEST.md` | This manifest |

## Modified

| Path | Change |
|---|---|
| `frontend/index.html` | Polish: upright font before CSS, no bare Noto Sans |
| `frontend/src/styles.css` | Polish: italic fix, cursors, desktop card, form alignment |
| `frontend/src/App.tsx` | Routes, lazy landing + fallback, nav, footer, toast |
| `frontend/src/components/DemoBanner.tsx` | Amber strip only; nav links removed |
| `frontend/src/components/Disclaimer.tsx` | Polish disclaimer layout |
| `frontend/src/components/officer/OfficerShell.tsx` | Polish officer header |
| `frontend/src/components/ReportForm.tsx` | Polish sections; draft-saved toast |
| `frontend/src/components/EvidencePacket.tsx` | WhatsApp + copy summary; back → `/report` |
| `frontend/src/components/PhotoSlot.tsx` | Stable test ids; desktop webcam, no capture input |
| `frontend/src/components/ReportList.tsx` | Empty card + create CTA |
| `frontend/src/components/StatusPill.tsx` | Online-ready and offline-ready labels |
| `frontend/src/components/officer/OfficerDashboard.tsx` | Empty card; clear-filters CTA |
| `frontend/src/components/officer/strings.ts` | Empty-state copy |
| `frontend/src/i18n/{en,hi,or}.json` | `guide.*` and banner nav keys removed; short shell keys added. 202 keys, parity held |
| `frontend/src/lib/router.ts` | `/report` route |
| `frontend/vercel.json` | Rewrite excludes `/api/` |
| `frontend/vite.config.ts` | `start_url: /report`, Landing/Webcam ignores, API denylist |
| `frontend/e2e/offline-sync.spec.ts` | `/report` routes; `photo-file-WIDE` selector |
| `scripts/check-budgets.mjs` | Precache leak check for lazy chunks |
| `SETUP_AND_EXECUTION.md` | How to run `python -m app.seed_demo` |

## Not in this zip

`HowItWorks.tsx`. Its copy is in `landingStrings.ts`. Applying the old
polish zip on top of this delta would put that component, and `guide.*`,
back into the precached shell.
