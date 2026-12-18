import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

/**
 * Phase 6 E2E - runs against the BUILT production bundle (never `vite dev`),
 * so the real Workbox service worker registers and serves the app shell
 * offline. Two webServers:
 *
 * 1. FastAPI on :8000 with a FRESH SQLite DB (/tmp/crop-e2e.db):
 *    migrations -> SAMPLE flood-zone seed (SEED_EVENT_ID) -> uvicorn,
 *    so the officer map overlay tests real seeded polygons (plan fix 2).
 * 2. `VITE_DEMO_MODE=true npm run build` (demo login button) then
 *    `vite preview` on :4173 with the /api proxy (preview.proxy).
 *
 * Local runs: export PLAYWRIGHT_BROWSERS_PATH=/var/tmp/crop/pw-browsers
 * (keeps ~130 MB of browsers out of the Workspace). CI uses the default
 * path + actions/cache.
 */

// Python launcher (portability, CI e2e job): local dev keeps its
// backend/.venv, GitHub Actions installs requirements GLOBALLY via
// actions/setup-python - so never hardcode .venv. Precedence:
//   $PYTHON -> backend/.venv/bin/python (if present) -> "python3" on PATH.
// Console scripts are siblings of a path-qualified interpreter, or plain
// names on PATH when the interpreter is a bare command (CI case).
const configDir = dirname(fileURLToPath(import.meta.url));
const venvPython = join(configDir, "../backend/.venv/bin/python");
const py = process.env.PYTHON ?? (existsSync(venvPython) ? venvPython : "python3");
const pyBin = py.includes("/") ? py.slice(0, py.lastIndexOf("/") + 1) : "";
const alembicBin = `${pyBin}alembic`;
const uvicornBin = `${pyBin}uvicorn`;

// Fresh DB + migrations + SAMPLE zone seed, then serve. The python -c code
// deliberately contains no quote characters so it nests cleanly inside the
// single-quoted bash -c string (never add quotes around $py/$bins here).
const backendCommand = [
  "bash -c '",
  "set -e; ",
  "rm -f /tmp/crop-e2e.db /tmp/crop-e2e.db-journal /tmp/crop-e2e.db-wal /tmp/crop-e2e.db-shm; ",
  "rm -rf /tmp/crop-e2e-storage; ",
  "export DATABASE_URL=sqlite:////tmp/crop-e2e.db STORAGE_DIR=/tmp/crop-e2e-storage ",
  "DEMO_MODE=true JWT_SECRET=e2e-jwt-secret-0123456789abcdef0123456789 RATE_LIMIT_ENABLED=false; ",
  `${alembicBin} upgrade head && `,
  `${py} -c "from app.db import SessionLocal; from app.constants import SEED_EVENT_ID; `,
  "from app.flood import ensure_sample_zones; db = SessionLocal(); ",
  `print(ensure_sample_zones(db, SEED_EVENT_ID)); db.close()" && `,
  `exec ${uvicornBin} app.main:app --host 127.0.0.1 --port 8000`,
  "'",
].join("");

const frontendCommand = [
  "bash -c '",
  "export VITE_DEMO_MODE=true; ",
  "npm run build && ",
  "exec npx vite preview --port 4173 --strictPort --host 127.0.0.1",
  "'",
].join("");

export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  // One worker: both specs share the single SQLite-backed API.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: "http://localhost:4173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      cwd: "../backend",
      command: backendCommand,
      url: "http://127.0.0.1:8000/api/v1/health",
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: frontendCommand,
      url: "http://localhost:4173/",
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
