#!/usr/bin/env bash
# =============================================================================
# staging-health-check.sh
# Health verification dedicated exclusively to the isolated staging stack
# (Docker Compose project: kucet_cms_staging, HTTP loopback: 127.0.0.1:8080).
# Never checks or restarts production containers.
#
# Exit codes: 0 = PASS, 1 = FAIL
# =============================================================================
set -eu
set -o pipefail 2>/dev/null || true

STAGING_HTTP="${STAGING_HTTP_URL:-http://127.0.0.1:8080/api/health}"
STAGING_RT="${STAGING_RT_URL:-http://127.0.0.1:4100/health}"
STAGING_STORAGE="${STAGING_STORAGE_ROOT:-/var/www/kucet-staging-storage}"
CRITICAL_FAIL=false

check_result() {
  local label="$1" status="$2" detail="$3"
  printf "%-32s | %-4s | %s\n" "$label" "$status" "$detail"
  [[ "$status" == "FAIL" ]] && CRITICAL_FAIL=true || true
}

STAGING_CONTAINERS=(
  "kucet-cms-staging-app"
  "kucet-cms-staging-realtime"
  "kucet-cms-staging-proxy"
  "kucet-cms-staging-db"
  "kucet-cms-staging-redis"
)

for c in "${STAGING_CONTAINERS[@]}"; do
  state=$(docker inspect --format='{{.State.Status}}' "$c" 2>/dev/null || echo "missing")
  health=$(docker inspect --format='{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' "$c" 2>/dev/null || echo "unknown")
  if [[ "$state" == "running" && "$health" != "unhealthy" ]]; then
    check_result "container:$c" "PASS" "running ($health)"
  else
    check_result "container:$c" "FAIL" "state=$state health=$health"
  fi
done

HTTP_CODE=$(curl -so /dev/null -w "%{http_code}" --max-time 5 "$STAGING_HTTP" 2>/dev/null || echo "000")
if [[ "$HTTP_CODE" == "200" ]]; then
  check_result "http:staging-proxy" "PASS" "HTTP $HTTP_CODE ($STAGING_HTTP)"
else
  check_result "http:staging-proxy" "FAIL" "HTTP $HTTP_CODE (expected 200)"
fi

RT_CODE=$(curl -so /dev/null -w "%{http_code}" --max-time 5 "$STAGING_RT" 2>/dev/null || echo "000")
if [[ "$RT_CODE" == "200" ]]; then
  check_result "http:staging-realtime" "PASS" "HTTP $RT_CODE ($STAGING_RT)"
else
  check_result "http:staging-realtime" "FAIL" "HTTP $RT_CODE (expected 200)"
fi

if docker exec kucet-cms-staging-db sh -c 'MYSQL_PWD="${MYSQL_PASSWORD:-$MYSQL_ROOT_PASSWORD}" mysql -h 127.0.0.1 -u "${MYSQL_USER:-root}" -D "${MYSQL_DATABASE:-kucet_cms_staging}" -NBe "SELECT 1"' >/dev/null 2>&1; then
  check_result "db:staging-ping" "PASS" "staging MySQL reachable"
else
  check_result "db:staging-ping" "FAIL" "staging MySQL ping failed"
fi

if docker exec kucet-cms-staging-redis redis-cli ping 2>/dev/null | grep -q "PONG"; then
  check_result "redis:staging-ping" "PASS" "PONG"
else
  check_result "redis:staging-ping" "FAIL" "staging Redis ping failed"
fi

if [[ -d "$STAGING_STORAGE" ]] && docker exec kucet-cms-staging-app sh -c "mkdir -p /app/storage/kucet/.health_test && echo ok > /app/storage/kucet/.health_test/probe.tmp && rm -rf /app/storage/kucet/.health_test" >/dev/null 2>&1; then
  check_result "storage:staging-writable" "PASS" "$STAGING_STORAGE writable as UID 1001"
else
  check_result "storage:staging-writable" "FAIL" "$STAGING_STORAGE missing or unwritable"
fi

if $CRITICAL_FAIL; then
  exit 1
fi
exit 0
