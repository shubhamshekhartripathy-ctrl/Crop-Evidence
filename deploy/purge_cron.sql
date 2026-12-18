-- Phase 6 · decision D6 — PRIMARY scheduler for the 24-hour demo purge.
--
-- Supabase free tier ships both pg_cron and pg_net, so the daily purge can
-- run entirely inside the database with $0 extra cost and no dependency on
-- GitHub-activity (the reason this is primary and the Actions workflow is
-- only the fallback - see .github/workflows/purge.yml for the 60-day caveat).
--
-- Run this once in the Supabase SQL editor, after replacing BOTH
-- placeholders:
--   1. API_PUBLIC_URL  - the public base URL of the FastAPI deployment
--                        (e.g. https://crop-evidence.onrender.com)
--   2. PURGE_SECRET    - the same value as the deployment's PURGE_SECRET
--                        env var. The endpoint is fail-closed: with an
--                        unset/empty secret every call is403, and a wrong
--                        header is403 (constant-time compare).
--
-- Schedule: daily 17:30 UTC = 23:00 IST - one local day boundary per run.
-- The endpoint is idempotent (age-based SELECT ... WHERE received_at <=
-- cutoff), so a missed or double-fired day is harmless. pg_net's default
-- timeout is raised: Render free-tier cold starts can take >5 s and the
-- first call of the day may hit one.

-- Idempotent upsert: cron.schedule replaces the job of the same name.
SELECT cron.schedule(
  'crop-demo-purge',          -- job name (unschedule by this name)
  '30 17 * * *',              -- daily 17:30 UTC (23:00 IST)
  $sql$
    SELECT net.http_post(
      url     := 'API_PUBLIC_URL/api/v1/admin/purge',
      headers := jsonb_build_object(
        'Content-Type',   'application/json',
        'X-Purge-Secret', 'PURGE_SECRET'
      ),
      body    := '{}'::jsonb,
      timeout_milliseconds := 60000
    ) AS request_id;
  $sql$
);

-- Verify the schedule landed:
--   SELECT jobid, schedule, jobname FROM cron.job WHERE jobname = 'crop-demo-purge';
-- Remove it again:
--   SELECT cron.unschedule('crop-demo-purge');
--
-- Manual smoke (from any shell, no cron needed):
--   curl -i -X POST "$API/api/v1/admin/purge" -H "X-Purge-Secret: $PURGE_SECRET"
--   -> 200 {"purged_reports": N, ...}   (or403 if the secret is not configured)
