#!/usr/bin/env bash
# =============================================================================
# setup-staging.sh
# Safe, idempotent isolated staging host preparation helper for KUCET CMS.
#
# Guardrails:
#   - Refuses production DB names (kucet_cms), shared TiDB (college_db), and
#     production storage/backup directories (/var/www/kucet-storage, /var/kucet-db-backup).
#   - Requires explicit --confirm or --dry-run (never mutates volumes or runs prod migrations).
#
# Usage:
#   bash DEPLOYMENT_PACKAGE/SCRIPTS/setup-staging.sh --dry-run
#   bash DEPLOYMENT_PACKAGE/SCRIPTS/setup-staging.sh --confirm
# =============================================================================
set -eu
set -o pipefail 2>/dev/null || true

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
STAGING_ENV_FILE="${STAGING_ENV_FILE:-$REPO_ROOT/.env.staging}"
COMPOSE_FILE="$REPO_ROOT/DEPLOYMENT_PACKAGE/docker-compose.staging.yml"

MODE=""
for arg in "$@"; do
  case "$arg" in
    --confirm) MODE="confirm" ;;
    --dry-run) MODE="dry-run" ;;
    --help|-h)
      echo "Usage: bash setup-staging.sh (--dry-run | --confirm)"
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument: $arg" >&2
      exit 1
      ;;
  esac
done

if [[ -z "$MODE" ]]; then
  echo "ERROR: Explicit mode flag required (--dry-run to validate or --confirm to create staging directories)." >&2
  exit 1
fi

if [[ ! -f "$STAGING_ENV_FILE" ]]; then
  echo "ERROR: Staging env file not found: $STAGING_ENV_FILE" >&2
  echo "Create it safely from template: cp .env.staging.example .env.staging && chmod 600 .env.staging" >&2
  exit 1
fi

# Safely load .env.staging into subshell inspection variables
set -a
# shellcheck disable=SC1090
source <(tr -d '\r' < "$STAGING_ENV_FILE" | sed -E 's/^([A-Za-z0-9_]+)=([^"'\''].*[[:space:]].*)$/\1="\2"/')
set +a

DB_DATABASE_VAL="${DB_DATABASE:-}"
DB_HOST_VAL="${DB_HOST:-}"
STORAGE_ROOT="${STAGING_STORAGE_ROOT:-/var/www/kucet-staging-storage}"
BACKUP_ROOT="${DB_BACKUP_PATH:-/var/kucet-staging-db-backup}"

# --- Strict Production & Shared Database Refusal Guards ---
if [[ -z "$DB_DATABASE_VAL" || "$DB_DATABASE_VAL" == "kucet_cms" || "$DB_DATABASE_VAL" == "college_db" ]]; then
  echo "CRITICAL REFUSAL: DB_DATABASE='$DB_DATABASE_VAL' is prohibited for staging (must not be kucet_cms or college_db)." >&2
  exit 2
fi

if [[ "$DB_HOST_VAL" == *"tidbcloud.com"* && "${ALLOW_STAGING_TIDB:-false}" != "true" ]]; then
  echo "CRITICAL REFUSAL: DB_HOST targets tidbcloud.com without ALLOW_STAGING_TIDB=true." >&2
  exit 2
fi

if [[ "$STORAGE_ROOT" == "/var/www/kucet-storage" || "$STORAGE_ROOT" == "/var/www/kucet-storage/"* ]]; then
  echo "CRITICAL REFUSAL: STAGING_STORAGE_ROOT ('$STORAGE_ROOT') overlaps production storage!" >&2
  exit 2
fi

if [[ "$BACKUP_ROOT" == "/var/kucet-db-backup" || "$BACKUP_ROOT" == "/kucet-db-backup" ]]; then
  echo "CRITICAL REFUSAL: DB_BACKUP_PATH ('$BACKUP_ROOT') overlaps production backups!" >&2
  exit 2
fi

if grep -qE "replace_with_|00000000000000000000000000000000" "$STAGING_ENV_FILE"; then
  echo "WARNING: Placeholder secrets detected in $STAGING_ENV_FILE. Replace before starting containers." >&2
fi

UPLOAD_DIRS=(
  "kucet/students/pfp"
  "kucet/students/signatures"
  "kucet/requests/pfp"
  "kucet/requests/signatures"
  "kucet/requests/proofs"
  "kucet/certificates/payments"
  "kucet/admission_drafts/pfp"
  "kucet/admission_drafts/signatures"
  "kucet/staff/pfp"
  "kucet/staff/signatures"
  "kucet/bug_reports"
  "kucet/backups"
  "kucet/.health_test"
  "kucet/institution"
)

echo "Staging Isolation Verified:"
echo "  Compose File  : $COMPOSE_FILE (project: kucet_cms_staging)"
echo "  DB Target     : host=$DB_HOST_VAL db=$DB_DATABASE_VAL"
echo "  Storage Root  : $STORAGE_ROOT"
echo "  Backup Root   : $BACKUP_ROOT"

if [[ "$MODE" == "dry-run" ]]; then
  echo "[DRY-RUN] No directories or containers modified."
  exit 0
fi

mkdir -p "$STORAGE_ROOT" "$BACKUP_ROOT"
chmod 755 "$STORAGE_ROOT" "$BACKUP_ROOT"
chown 1001:1001 "$STORAGE_ROOT" "$BACKUP_ROOT" 2>/dev/null || sudo chown 1001:1001 "$STORAGE_ROOT" "$BACKUP_ROOT" 2>/dev/null || true

for rel in "${UPLOAD_DIRS[@]}"; do
  target="$STORAGE_ROOT/$rel"
  mkdir -p "$target"
  chown 1001:1001 "$target" 2>/dev/null || sudo chown 1001:1001 "$target" 2>/dev/null || true
  if [[ "$rel" == "kucet/institution" ]]; then
    chmod 755 "$target"
  else
    chmod 775 "$target"
  fi
done

echo "[setup-staging] Isolated staging directories initialized (no volumes deleted, no migrations executed)."
