#!/usr/bin/env node
/**
 * Size-budget gate (Phase 2 spec):
 *   - main JS entry, gzipped        < 150 kB
 *   - Workbox precache total, raw   < 650 KiB (was 500; D7)
 * Exits non-zero on regression. Run after `npm run build`.
 */
import { readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";

const dist = join(import.meta.dirname, "..", "frontend", "dist");

function fail(msg) {
  console.error(`BUDGET FAIL: ${msg}`);
  process.exit(1);
}

// --- main JS (module script in index.html), gzipped ---
const html = readFileSync(join(dist, "index.html"), "utf8");
const m = html.match(/<script[^>]*type="module"[^>]*src="\/([^"]+\.js)"/);
if (!m) fail("could not find the main module script in dist/index.html");
const jsBytes = readFileSync(join(dist, m[1]));
const gz = gzipSync(jsBytes, { level: 9 }).length;
const jsLimit = 150 * 1024;
console.log(`main JS  ${m[1]}: ${(gz / 1024).toFixed(2)} kB gzip (limit ${jsLimit / 1024} kB)`);
if (gz >= jsLimit) fail("main JS exceeds gzip budget");

// --- Workbox precache manifest total, raw bytes ---
const sw = readFileSync(join(dist, "sw.js"), "utf8");
// Workbox minified output uses {url:"..."}; quoted form covered too.
const urls = [...sw.matchAll(/["']?url["']?\s*:\s*["']([^"']+)["']/g)].map((x) => x[1]);
if (urls.length === 0) fail("no precache entries found in dist/sw.js");
let total = 0;
for (const u of urls) {
  total += statSync(join(dist, u)).size;
}
// 500 -> 650 KiB in Phase 3 for the 4 subset font files (before/after
// numbers in DECISIONS_AND_HISTORY.md, decision D7).
const precacheLimit = 650 * 1024;
console.log(
  `precache ${urls.length} files: ${(total / 1024).toFixed(2)} KiB raw (limit ${precacheLimit / 1024} KiB)`,
);
if (total >= precacheLimit) fail("Workbox precache exceeds budget");

// Lazy chunks must never be precached (four-way isolation, Tier 1 adds
// Landing + Webcam to the Officer/Demo/leaflet set). Workbox inlines the
// precache manifest, so a chunk name here means globIgnores failed.
const forbidden = /Officer|leaflet|Demo|Landing|Webcam/;
const leaked = urls.filter((u) => forbidden.test(u));
if (leaked.length) fail(`lazy chunks leaked into precache: ${leaked.join(", ")}`);

console.log("BUDGET OK");
