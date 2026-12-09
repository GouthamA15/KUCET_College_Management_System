#!/usr/bin/env bash
# =============================================================================
# setup-staging.sh
# Safe, idempotent isolated staging host directory helper for KUCET CMS.
#
# Guardrails:
#   - Refuses production DB names (kucet_cms), shared TiDB (college_db), and
#     production storage/backup directories (/var/www/kucet-storage, /var/kucet-db-backup).
#   - Verifies parent directories and rejects symlinks before mkdir/chown/chmod.
#   - Sets UID/GID 1001:1001 (nextjs:nodejs) non-recursively on staging dirs only.
#   - Requires explicit --dry-run or --confirm (never deletes volumes or runs prod migrations).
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
if [[ -z "$DB_DATABASE_VAL" || "$DB_DATABASE_VAL" != "kucet_cms_staging" ]]; then
  echo "CRITICAL REFUSAL: DB_DATABASE='$DB_DATABASE_VAL' invalid; staging DB_DATABASE must be exactly 'kucet_cms_staging'." >&2
  exit 2
fi

if [[ "$DB_HOST_VAL" == *"tidbcloud.com"* && "${ALLOW_STAGING_TIDB:-false}" != "true" ]]; then
  echo "CRITICAL REFUSAL: DB_HOST targets tidbcloud.com without ALLOW_STAGING_TIDB=true." >&2
  exit 2
fi

check_safe_staging_path() {
  local p="$1"
  local label="$2"
  local parent
  parent="$(dirname "$p")"

  if [[ "$p" == "/var/www/kucet-storage" || "$p" == "/var/www/kucet-storage/"* || "$p" == "/var/kucet-db-backup" || "$p" == "/var/kucet-db-backup/"* || "$p" == "/kucet-db-backup" ]]; then
    echo "CRITICAL REFUSAL: $label ('$p') overlaps production directory!" >&2
    exit 2
  fi

  if [[ -L "$p" || -L "$parent" ]]; then
    echo "CRITICAL REFUSAL: Symlink detected on $label ('$p') or its parent ('$parent')!" >&2
    exit 2
  fi

  if [[ -d "$parent" ]]; then
    local resolved_parent
    resolved_parent="$(readlink -f "$parent")"
    if [[ "$resolved_parent" == "/var/www/kucet-storage"* || "$resolved_parent" == "/var/kucet-db-backup"* || "$resolved_parent" == "/kucet-db-backup"* ]]; then
      echo "CRITICAL REFUSAL: Parent path resolves inside production directory ($resolved_parent)!" >&2
      exit 2
    fi
  elif [[ "$MODE" == "confirm" ]]; then
    echo "INFO: Parent directory '$parent' does not exist yet; creating parent cleanly."
    mkdir -p "$parent"
  fi
}

check_safe_staging_path "$STORAGE_ROOT" "STAGING_STORAGE_ROOT"
check_safe_staging_path "$BACKUP_ROOT" "DB_BACKUP_PATH"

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
  echo "[DRY-RUN] Parent/symlink/path checks passed. No directories or containers modified."
  exit 0
fi

mkdir -p "$STORAGE_ROOT" "$BACKUP_ROOT"
chmod 755 "$STORAGE_ROOT"
chmod 750 "$BACKUP_ROOT"
# Set ownership non-recursively on staging roots (UID/GID 1001 matches Dockerfile nextjs:nodejs)
chown 1001:1001 "$STORAGE_ROOT" "$BACKUP_ROOT" 2>/dev/null || sudo chown 1001:1001 "$STORAGE_ROOT" "$BACKUP_ROOT" 2>/dev/null || true

for rel in "${UPLOAD_DIRS[@]}"; do
  target="$STORAGE_ROOT/$rel"
  if [[ -L "$target" ]]; then
    echo "CRITICAL REFUSAL: Symlink detected at upload target '$target'!" >&2
    exit 2
  fi
  mkdir -p "$target"
  chown 1001:1001 "$target" 2>/dev/null || sudo chown 1001:1001 "$target" 2>/dev/null || true
  if [[ "$rel" == "kucet/institution" ]]; then
    chmod 755 "$target"
  else
    chmod 775 "$target"
  fi
done

echo "[setup-staging] Isolated staging directories initialized (no volumes deleted, no production dirs modified)."
