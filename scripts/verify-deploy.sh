#!/usr/bin/env bash
# Post-deploy smoke checks (Gate 0.3). No credentials required.
#
# Usage:  ./scripts/verify-deploy.sh <FRONTEND_URL> <API_URL>
# e.g.    ./scripts/verify-deploy.sh https://crop-evidence.vercel.app https://crop-evidence.onrender.com
set -u

FRONT="${1:?usage: verify-deploy.sh <FRONTEND_URL> <API_URL>}"
API="${2:?usage: verify-deploy.sh <FRONTEND_URL> <API_URL>}"
fail=0

check() {
  local name="$1" url="$2" expect="${3:-200}"
  local code
  code=$(curl -s -o /tmp/verify-deploy.body -w '%{http_code}' --max-time 30 "$url" || echo "000")
  if [ "$code" = "$expect" ]; then
    echo "PASS  $name ($code) $url"
  else
    echo "FAIL  $name (got $code, want $expect) $url"
    fail=1
  fi
}

# Frontend / PWA
check "frontend index"            "$FRONT/"
check "PWA manifest"              "$FRONT/manifest.webmanifest"
check "service worker"            "$FRONT/sw.js"

# API (health first: the rest prove migrations ran)
check "api health"                "$API/api/v1/health"
check "events active"             "$API/api/v1/events/active"
check "reports summary"           "$API/api/v1/reports/summary"

if [ "$fail" -eq 0 ]; then
  echo "ALL CHECKS PASSED"
else
  echo "SOME CHECKS FAILED"
fi
exit "$fail"
