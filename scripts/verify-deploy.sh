#!/usr/bin/env bash
# Post-deploy smoke checks (Gate 0.3). No credentials required.
#
# Usage:  ./scripts/verify-deploy.sh <FRONTEND_URL> <API_URL>
# e.g.    ./scripts/verify-deploy.sh https://crop-evidence.vercel.app https://crop-evidence.onrender.com
#
# Demo awareness (phase 6 fix #5): EXPECT_DEMO defaults to true because the
# public deployment IS the demo. Set EXPECT_DEMO=false for a non-demo
# deployment - the demo-login capability must then be absent (404), and the
# authenticated demo checks are skipped instead of failing.
set -u

FRONT="${1:?usage: verify-deploy.sh <FRONTEND_URL> <API_URL>}"
API="${2:?usage: verify-deploy.sh <FRONTEND_URL> <API_URL>}"
EXPECT_DEMO="${EXPECT_DEMO:-true}"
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

check_post() {
  local name="$1" url="$2" expect="${3:-200}" data="${4:-}"
  local code
  code=$(curl -s -o /tmp/verify-deploy.body -w '%{http_code}' --max-time 30 \
    -X POST -H "Content-Type: application/json" ${data:+-d "$data"} "$url" || echo "000")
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
# /reports/summary is a demo-only capability (404 outside demo mode).
if [ "$EXPECT_DEMO" = "true" ]; then
  check "reports summary"         "$API/api/v1/reports/summary" 200
else
  check "reports summary hidden"  "$API/api/v1/reports/summary" 404
fi

# ---- demo capability (fix #5) --------------------------------------------
if [ "$EXPECT_DEMO" = "true" ]; then
  # 1) demo login issues a token
  check_post "demo login" "$API/api/v1/auth/demo-login" 200 '{}'
  TOKEN=$(python3 -c 'import json,sys; print(json.load(sys.stdin).get("access_token",""))' \
    < /tmp/verify-deploy.body 2>/dev/null || echo "")
  if [ -z "$TOKEN" ]; then
    echo "FAIL  demo login returned no access_token"
    fail=1
  else
    # 2) authenticated officer list (demo role) works
    code=$(curl -s -o /tmp/verify-deploy.body -w '%{http_code}' --max-time 30 \
      -H "Authorization: Bearer $TOKEN" "$API/api/v1/reports" || echo "000")
    if [ "$code" = "200" ]; then
      echo "PASS  authenticated /reports (200)"
    else
      echo "FAIL  authenticated /reports (got $code, want 200)"
      fail=1
    fi
    # 3) flood-zones layer for the active event (SAMPLE polygons)
    EVENT_ID=$(curl -s --max-time 30 "$API/api/v1/events/active" \
      | python3 -c 'import json,sys; ev=json.load(sys.stdin).get("events") or []; print(ev[0]["id"] if ev else "")' \
      2>/dev/null || echo "")
    if [ -z "$EVENT_ID" ]; then
      echo "FAIL  flood-zones: no active event id"
      fail=1
    else
      code=$(curl -s -o /tmp/verify-deploy.body -w '%{http_code}' --max-time 30 \
        -H "Authorization: Bearer $TOKEN" \
        "$API/api/v1/events/$EVENT_ID/flood-zones" || echo "000")
      if [ "$code" = "200" ]; then
        echo "PASS  flood-zones (200) event=$EVENT_ID"
        ZONES=$(python3 -c 'import json,sys; print(json.load(sys.stdin).get("metadata",{}).get("zone_count","?"))' \
          < /tmp/verify-deploy.body 2>/dev/null || echo "?")
        if [ "$ZONES" = "0" ] || [ "$ZONES" = "?" ]; then
          echo "WARN  flood-zones zone_count=$ZONES (SAMPLE layer empty?)"
        fi
      else
        echo "FAIL  flood-zones (got $code, want 200) event=$EVENT_ID"
        fail=1
      fi
    fi
    # Unauthenticated officer list must be gated (401, no token).
    check "reports gated without token" "$API/api/v1/reports" 401
  fi
else
  # Non-demo deployment: the capability must not exist (404, not403).
  check_post "demo login absent" "$API/api/v1/auth/demo-login" 404 '{}'
fi

if [ "$fail" -eq 0 ]; then
  echo "ALL CHECKS PASSED"
else
  echo "SOME CHECKS FAILED"
fi
exit "$fail"
