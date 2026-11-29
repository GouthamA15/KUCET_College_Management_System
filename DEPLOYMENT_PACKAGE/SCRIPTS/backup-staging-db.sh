#!/usr/bin/env bash
# =============================================================================
# backup-staging-db.sh
# Creates a secure pre-migration backup of the isolated staging MySQL database
# (kucet_cms_staging) into /var/kucet-staging-db-backup ONLY.
#
# Security controls:
#   - Loads credentials strictly from .env.staging (never relies on pre-exported env).
#   - Refuses production/shared DB names (must equal kucet_cms_staging).
#   - Refuses production backup paths.
#   - Passes root credentials into mysqldump via a 0600 temporary defaults file
#     inside the container (never exposes passwords on CLI argv / ps logs).
#
# Usage:
#   bash DEPLOYMENT_PACKAGE/SCRIPTS/backup-staging-db.sh [--dry-run]
# =============================================================================
set -eu
set -o pipefail 2>/dev/null || true

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
STAGING_ENV_FILE="${STAGING_ENV_FILE:-$REPO_ROOT/.env.staging}"
DRY_RUN=false

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=true ;;
    --help|-h)
      echo "Usage: bash backup-staging-db.sh [--dry-run]"
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument: $arg" >&2
      exit 1
      ;;
  esac
done

if [[ ! -f "$STAGING_ENV_FILE" ]]; then
  echo "ERROR: Staging env file not found: $STAGING_ENV_FILE" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
source <(tr -d '\r' < "$STAGING_ENV_FILE" | sed -E 's/^([A-Za-z0-9_]+)=([^"'\''].*[[:space:]].*)$/\1="\2"/')
set +a

DB_DATABASE_VAL="${DB_DATABASE:-}"
BACKUP_ROOT="${DB_BACKUP_PATH:-/var/kucet-staging-db-backup}"
ROOT_PW="${DB_ROOT_PASSWORD:-}"
CONTAINER_NAME="kucet-cms-staging-db"

if [[ "$DB_DATABASE_VAL" != "kucet_cms_staging" ]]; then
  echo "CRITICAL REFUSAL: DB_DATABASE='$DB_DATABASE_VAL' is invalid; backup allowed ONLY for 'kucet_cms_staging'." >&2
  exit 2
fi

if [[ "$BACKUP_ROOT" != "/var/kucet-staging-db-backup" && "${ALLOW_CUSTOM_STAGING_BACKUP_PATH:-false}" != "true" ]]; then
  echo "CRITICAL REFUSAL: Staging backups must target '/var/kucet-staging-db-backup' (got '$BACKUP_ROOT')." >&2
  exit 2
fi

if [[ -L "$BACKUP_ROOT" ]]; then
  echo "CRITICAL REFUSAL: Backup directory '$BACKUP_ROOT' must not be a symlink." >&2
  exit 2
fi

if [[ -z "$ROOT_PW" || "$ROOT_PW" == replace_with_* ]]; then
  echo "ERROR: DB_ROOT_PASSWORD in $STAGING_ENV_FILE is missing or still a placeholder." >&2
  exit 1
fi

STAMP="$(date +%Y%m%d_%H%M%S)"
OUT_FILE="$BACKUP_ROOT/pre_0040_staging_${STAMP}.sql"
SUM_FILE="${OUT_FILE}.sha256"

if $DRY_RUN; then
  echo "[DRY-RUN] Validated .env.staging, container='$CONTAINER_NAME', db='$DB_DATABASE_VAL', dest='$OUT_FILE' (using protected defaults-extra-file via stdin)."
  exit 0
fi

mkdir -p "$BACKUP_ROOT"
chmod 750 "$BACKUP_ROOT"

if [[ "$(docker inspect --format='{{.State.Status}}' "$CONTAINER_NAME" 2>/dev/null || echo missing)" != "running" ]]; then
  echo "ERROR: Staging database container '$CONTAINER_NAME' is not running." >&2
  exit 1
fi

# Stream protected MySQL client config over stdin into container mktemp file (0600, auto-removed on EXIT)
umask 077
printf '[client]\nuser=root\npassword=%s\n' "$ROOT_PW" | \
  docker exec -i "$CONTAINER_NAME" sh -c '
    umask 077
    CNF=$(mktemp /tmp/.my.staging.XXXXXX)
    trap "rm -f \"$CNF\"" EXIT
    cat > "$CNF"
    mysqldump --defaults-extra-file="$CNF" --single-transaction --routines --triggers "'"$DB_DATABASE_VAL"'"
  ' > "$OUT_FILE"

if [[ ! -s "$OUT_FILE" ]]; then
  rm -f "$OUT_FILE"
  echo "ERROR: Staging backup produced an empty file; removed $OUT_FILE." >&2
  exit 1
fi

chmod 600 "$OUT_FILE"
sha256sum "$OUT_FILE" > "$SUM_FILE"
chmod 600 "$SUM_FILE"

echo "[backup-staging-db] Staging backup verified cleanly: $OUT_FILE ($(wc -c < "$OUT_FILE") bytes)"
