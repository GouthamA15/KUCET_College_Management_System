#!/usr/bin/env bash
# =============================================================================
# KUCET CMS — Production Automated Database Backup & Retention Script
# Canonical Schedule: Daily at 02:00 AM IST (0 2 * * *)
# Coverage:
#   - Primary CMS database (`kucet_cms` / DB_DATABASE)
#   - Events database (`kucet_event` / EXPERIMENT_DB_DATABASE)
# Features:
#   - Protected 0600 MySQL defaults-extra-file over stdin (zero CLI/env secrets)
#   - Atomic dump, gzip -t integrity validation, and post-compression SHA-256
#   - Header + "Dump completed" footer verification
#   - Least-privilege 0640 permissions (root:1001 / group 1001 readable by app)
#   - Independent per-database 14-day routine retention & 30-day emergency protection
#   - Concurrency lock protection & structured status sidecar (.backup-status.json)
# =============================================================================
set +x
set -eu
set -o pipefail 2>/dev/null || true

# ---------------------------------------------------------------------------
# Configuration & Environment
# ---------------------------------------------------------------------------
KUCET_CMS_DIR="${KUCET_CMS_DIR:-/var/www/kucet-cms}"
ENV_FILE="${ENV_FILE:-$KUCET_CMS_DIR/.env.production}"
BACKUP_DIR="${DB_BACKUP_PATH:-/var/kucet-db-backup}"
CONTAINER_NAME="${CONTAINER_NAME:-kucet-cms-db}"
BACKUP_GID="${BACKUP_GID:-1001}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
EMERGENCY_RETENTION_DAYS="${EMERGENCY_RETENTION_DAYS:-30}"
BACKUP_INCLUDE_EVENT_DB="${BACKUP_INCLUDE_EVENT_DB:-true}"
TIMESTAMP=$(date +"%Y-%m-%d_%H-%M-%S")
START_EPOCH=$(date +%s)

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [DATABASE_BACKUP] $*"
}

read_env_key() {
  local key="$1"
  local file="$2"
  grep -E "^${key}=" "$file" 2>/dev/null | tail -n 1 | cut -d '=' -f2- | tr -d '\r' | sed -E 's/^["'\''](.*)["'\'']$/\1/' || true
}

send_failure_alert() {
  local message="$1"
  if [[ -n "${BACKUP_ALERT_WEBHOOK_URL:-}" ]]; then
    local safe_msg
    safe_msg=$(printf '%s' "$message" | tr '\n' ' ' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')
    curl -sS --max-time 10 -X POST \
      -H "Content-Type: application/json" \
      -d "{\"text\":\"${safe_msg}\"}" \
      "$BACKUP_ALERT_WEBHOOK_URL" >/dev/null 2>&1 || true
  fi
}

# ---------------------------------------------------------------------------
# Ensure canonical backup directory exists with least-privilege group access
# ---------------------------------------------------------------------------
if [[ -L "$BACKUP_DIR" ]]; then
  log "ERROR: Backup directory '$BACKUP_DIR' must not be a symlink."
  exit 2
fi

if ! mkdir -p "$BACKUP_DIR" 2>/dev/null || [[ ! -w "$BACKUP_DIR" ]]; then
  log "ERROR: Canonical backup directory '$BACKUP_DIR' is missing or not writable."
  exit 1
fi

chgrp "$BACKUP_GID" "$BACKUP_DIR" 2>/dev/null || true
chmod 2770 "$BACKUP_DIR" 2>/dev/null || chmod 750 "$BACKUP_DIR" 2>/dev/null || true

LOCK_FILE="$BACKUP_DIR/.backup.lock"
ACTIVE_TMP_SQL=""
ACTIVE_TMP_GZ=""
ACTIVE_TMP_SHA=""
HOST_MY_CNF=""
LOCK_ACQUIRED=false
BACKUP_SUCCEEDED=false

PRIMARY_STATUS="PENDING"
PRIMARY_FILENAME=""
PRIMARY_SIZE=0
PRIMARY_SHA=""
EVENT_STATUS="SKIPPED"
EVENT_FILENAME=""
EVENT_SIZE=0
EVENT_SHA=""
ACTIVE_TARGET_DB=""

write_status_file() {
  local status="$1"
  local err_msg="${2:-}"
  local end_epoch
  end_epoch=$(date +%s)
  local duration_ms=$(( (end_epoch - START_EPOCH) * 1000 ))
  local status_file="$BACKUP_DIR/.backup-status.json"
  local tmp_status
  tmp_status=$(mktemp "${status_file}.tmp.XXXXXX" 2>/dev/null || echo "${status_file}.tmp.$$")
  local safe_err
  safe_err=$(printf '%s' "$err_msg" | tr '\n' ' ' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')

  cat > "$tmp_status" <<EOF
{
  "status": "${status}",
  "filename": "${PRIMARY_FILENAME}",
  "database": "${DB_NAME_VAL:-unknown}",
  "sizeBytes": ${PRIMARY_SIZE:-0},
  "checksum": "${PRIMARY_SHA}",
  "eventDatabase": "${EVENT_DB_NAME_VAL:-}",
  "eventStatus": "${EVENT_STATUS}",
  "eventFilename": "${EVENT_FILENAME}",
  "eventSizeBytes": ${EVENT_SIZE:-0},
  "eventChecksum": "${EVENT_SHA}",
  "databases": {
    "primary": {
      "database": "${DB_NAME_VAL:-unknown}",
      "status": "${PRIMARY_STATUS}",
      "filename": "${PRIMARY_FILENAME}",
      "sizeBytes": ${PRIMARY_SIZE:-0},
      "checksum": "${PRIMARY_SHA}"
    },
    "event": {
      "database": "${EVENT_DB_NAME_VAL:-}",
      "status": "${EVENT_STATUS}",
      "filename": "${EVENT_FILENAME}",
      "sizeBytes": ${EVENT_SIZE:-0},
      "checksum": "${EVENT_SHA}"
    }
  },
  "error": "${safe_err}",
  "durationMs": ${duration_ms},
  "completedAt": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
}
EOF
  chgrp "$BACKUP_GID" "$tmp_status" 2>/dev/null || true
  chmod 0640 "$tmp_status" 2>/dev/null || true
  mv -f "$tmp_status" "$status_file" 2>/dev/null || true
}

cleanup() {
  local exit_code=$?
  rm -f "$ACTIVE_TMP_SQL" "$ACTIVE_TMP_GZ" "$ACTIVE_TMP_SHA" 2>/dev/null || true
  if [[ -n "$HOST_MY_CNF" && -f "$HOST_MY_CNF" ]]; then
    rm -f "$HOST_MY_CNF" || true
  fi
  if [[ "$LOCK_ACQUIRED" == "true" ]]; then
    rm -f "$LOCK_FILE" || true
  fi
  if [[ $exit_code -ne 0 && "$BACKUP_SUCCEEDED" != "true" ]]; then
    write_status_file "FAILED" "Nightly backup failed for ${ACTIVE_TARGET_DB:-${DB_NAME_VAL:-kucet_cms}} (exit ${exit_code})"
    send_failure_alert "CRITICAL: KUCET database backup failed on $(hostname) for ${ACTIVE_TARGET_DB:-${DB_NAME_VAL:-kucet_cms}} (exit ${exit_code})."
  fi
}
trap cleanup EXIT INT TERM

# ---------------------------------------------------------------------------
# 1. Concurrency Lock Guard
# ---------------------------------------------------------------------------
if [[ -f "$LOCK_FILE" ]]; then
  LOCK_AGE_SEC=$(( $(date +%s) - $(stat -c %Y "$LOCK_FILE" 2>/dev/null || stat -f %m "$LOCK_FILE" 2>/dev/null || echo 0) ))
  if [[ "$LOCK_AGE_SEC" -lt 900 ]]; then
    log "ERROR: Another backup or restore operation is active (Lock age: ${LOCK_AGE_SEC}s). Aborting."
    exit 1
  else
    log "WARN: Found stale lock file (>15 mins). Removing."
    rm -f "$LOCK_FILE"
  fi
fi

umask 027
printf '{"operation":"cron-backup","timestamp":%s,"pid":%s}\n' "$(date +%s)" "$$" > "$LOCK_FILE"
chgrp "$BACKUP_GID" "$LOCK_FILE" 2>/dev/null || true
chmod 0640 "$LOCK_FILE" 2>/dev/null || true
LOCK_ACQUIRED=true

# ---------------------------------------------------------------------------
# 2. Extract Credentials Securely (Prefer dedicated BACKUP_DB_* if configured)
# ---------------------------------------------------------------------------
if [[ -f "$ENV_FILE" ]]; then
  BACKUP_ALERT_WEBHOOK_URL="${BACKUP_ALERT_WEBHOOK_URL:-$(read_env_key BACKUP_ALERT_WEBHOOK_URL "$ENV_FILE")}"
  DB_USER_VAL=$(read_env_key BACKUP_DB_USER "$ENV_FILE")
  DB_PASS_VAL=$(read_env_key BACKUP_DB_PASSWORD "$ENV_FILE")
  if [[ -z "$DB_USER_VAL" ]]; then
    DB_USER_VAL=$(read_env_key DB_USER "$ENV_FILE")
  fi
  if [[ -z "$DB_PASS_VAL" ]]; then
    DB_PASS_VAL=$(read_env_key DB_PASSWORD "$ENV_FILE")
  fi
  DB_NAME_VAL=$(read_env_key DB_DATABASE "$ENV_FILE")
  DB_HOST_VAL=$(read_env_key DB_HOST "$ENV_FILE")
  DB_PORT_VAL=$(read_env_key DB_PORT "$ENV_FILE")

  EVENT_DB_NAME_VAL="${EXPERIMENT_DB_DATABASE:-$(read_env_key EXPERIMENT_DB_DATABASE "$ENV_FILE")}"
  EVENT_DB_USER_VAL="${EXPERIMENT_DB_USER:-$(read_env_key EXPERIMENT_DB_USER "$ENV_FILE")}"
  EVENT_DB_PASS_VAL="${EXPERIMENT_DB_PASSWORD:-$(read_env_key EXPERIMENT_DB_PASSWORD "$ENV_FILE")}"
  EVENT_DB_HOST_VAL="${EXPERIMENT_DB_HOST:-$(read_env_key EXPERIMENT_DB_HOST "$ENV_FILE")}"
  EVENT_DB_PORT_VAL="${EXPERIMENT_DB_PORT:-$(read_env_key EXPERIMENT_DB_PORT "$ENV_FILE")}"
else
  DB_USER_VAL="${BACKUP_DB_USER:-${DB_USER:-}}"
  DB_PASS_VAL="${BACKUP_DB_PASSWORD:-${DB_PASSWORD:-}}"
  DB_NAME_VAL="${DB_DATABASE:-}"
  DB_HOST_VAL="${DB_HOST:-}"
  DB_PORT_VAL="${DB_PORT:-}"

  EVENT_DB_NAME_VAL="${EXPERIMENT_DB_DATABASE:-}"
  EVENT_DB_USER_VAL="${EXPERIMENT_DB_USER:-}"
  EVENT_DB_PASS_VAL="${EXPERIMENT_DB_PASSWORD:-}"
  EVENT_DB_HOST_VAL="${EXPERIMENT_DB_HOST:-}"
  EVENT_DB_PORT_VAL="${EXPERIMENT_DB_PORT:-}"
fi

DB_USER_VAL="${DB_USER_VAL:-root}"
DB_NAME_VAL="${DB_NAME_VAL:-kucet_cms}"
DB_HOST_VAL="${DB_HOST_VAL:-127.0.0.1}"
DB_PORT_VAL="${DB_PORT_VAL:-3306}"

if [[ -z "$EVENT_DB_NAME_VAL" && "$DB_NAME_VAL" == "kucet_cms" ]]; then
  EVENT_DB_NAME_VAL="kucet_event"
fi
EVENT_DB_USER_VAL="${EVENT_DB_USER_VAL:-$DB_USER_VAL}"
EVENT_DB_PASS_VAL="${EVENT_DB_PASS_VAL:-$DB_PASS_VAL}"
EVENT_DB_HOST_VAL="${EVENT_DB_HOST_VAL:-$DB_HOST_VAL}"
EVENT_DB_PORT_VAL="${EVENT_DB_PORT_VAL:-$DB_PORT_VAL}"

if [[ -z "$DB_PASS_VAL" ]]; then
  log "ERROR: Database backup password is empty or missing."
  exit 1
fi

# ---------------------------------------------------------------------------
# Helper: Dump, verify, compress, checksum, publish, and prune a single DB
# ---------------------------------------------------------------------------
enforce_prefix_retention() {
  local prefix="$1"
  log "Enforcing ${RETENTION_DAYS}-day retention policy for '${prefix}_*.sql.gz' on ${BACKUP_DIR}..."

  local find_args=("$BACKUP_DIR" -maxdepth 1 -type f)
  if [[ "$prefix" == "kucet_cms" ]]; then
    find_args+=(\( -name "kucet_cms_*.sql.gz" -o -name "db_*.sql.gz" \))
  else
    find_args+=(-name "${prefix}_*.sql.gz")
  fi

  local all_backups
  all_backups=$(find "${find_args[@]}" | sort -r || true)
  local backup_count
  backup_count=$(printf '%s\n' "$all_backups" | grep -c . || true)

  if [[ "$backup_count" -le 1 ]]; then
    return 0
  fi

  local latest_backup
  latest_backup=$(printf '%s\n' "$all_backups" | head -n 1)

  while IFS= read -r old_file; do
    [[ -z "$old_file" ]] && continue
    if [[ "$old_file" == "$latest_backup" ]]; then
      log "Preserving latest ${prefix} backup even if older than ${RETENTION_DAYS} days: ${old_file}"
      continue
    fi
    if [[ "$old_file" == *"_emergency_pre_restore"* ]]; then
      if find "$old_file" -maxdepth 0 -mtime +"$EMERGENCY_RETENTION_DAYS" | grep -q .; then
        log "Pruning expired emergency snapshot (>${EMERGENCY_RETENTION_DAYS} days): ${old_file}"
        rm -f "$old_file" "${old_file}.sha256" || true
      fi
      continue
    fi
    log "Pruning expired backup (>${RETENTION_DAYS} days): ${old_file}"
    rm -f "$old_file" "${old_file}.sha256" || true
  done < <(find "${find_args[@]}" -mtime +"$RETENTION_DAYS")
}

escape_cnf_value() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

backup_single_database() {
  local prefix="$1"
  local target_db="$2"
  local target_host="$3"
  local target_port="$4"
  local target_user="$5"
  local target_pass="$6"

  ACTIVE_TARGET_DB="$target_db"
  local out_filename="${prefix}_${TIMESTAMP}.sql.gz"
  ACTIVE_TMP_SQL=$(mktemp "$BACKUP_DIR/.tmp_${out_filename}.XXXXXX.sql")
  ACTIVE_TMP_GZ=$(mktemp "$BACKUP_DIR/.tmp_${out_filename}.XXXXXX.gz")
  ACTIVE_TMP_SHA=$(mktemp "$BACKUP_DIR/.tmp_${out_filename}.XXXXXX.sha256")
  local final_file="$BACKUP_DIR/$out_filename"
  local checksum_file="$BACKUP_DIR/${out_filename}.sha256"

  local esc_user esc_pass
  esc_user=$(escape_cnf_value "$target_user")
  esc_pass=$(escape_cnf_value "$target_pass")

  log "Starting database backup snapshot for database: '${target_db}' (${out_filename})"

  if command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' | grep -qxF "$CONTAINER_NAME"; then
    log "Dumping '${target_db}' via Docker container: ${CONTAINER_NAME}..."
    if ! printf '[client]\nuser="%s"\npassword="%s"\n' "$esc_user" "$esc_pass" | \
      docker exec -i "$CONTAINER_NAME" sh -c '
        umask 077
        CNF=$(mktemp /tmp/.my.backup.XXXXXX)
        cleanup_cnf() { rm -f "$CNF"; }
        trap cleanup_cnf EXIT INT TERM
        cat > "$CNF"
        mysqldump \
          --defaults-extra-file="$CNF" \
          --no-tablespaces \
          --single-transaction \
          --quick \
          --routines \
          --triggers \
          --events \
          --hex-blob \
          "$1"
      ' _ "$target_db" > "$ACTIVE_TMP_SQL"; then
      log "ERROR: Docker mysqldump execution failed for '${target_db}'!"
      exit 1
    fi
  elif command -v mysqldump >/dev/null 2>&1; then
    log "Dumping '${target_db}' via Host mysqldump binary..."
    HOST_MY_CNF=$(mktemp /tmp/.my.hostbackup.XXXXXX)
    chmod 0600 "$HOST_MY_CNF"
    printf '[client]\nhost="%s"\nport=%s\nuser="%s"\npassword="%s"\n' \
      "$(escape_cnf_value "$target_host")" "$target_port" "$esc_user" "$esc_pass" > "$HOST_MY_CNF"
    if ! mysqldump \
      --defaults-extra-file="$HOST_MY_CNF" \
      --no-tablespaces \
      --single-transaction \
      --quick \
      --routines \
      --triggers \
      --events \
      --hex-blob \
      "$target_db" > "$ACTIVE_TMP_SQL"; then
      log "ERROR: Host mysqldump execution failed for '${target_db}'!"
      exit 1
    fi
    rm -f "$HOST_MY_CNF"
    HOST_MY_CNF=""
  else
    log "ERROR: Neither Docker container '${CONTAINER_NAME}' nor host 'mysqldump' found!"
    exit 1
  fi

  if [[ ! -s "$ACTIVE_TMP_SQL" ]]; then
    log "ERROR: Exported SQL file for '${target_db}' is missing or 0 bytes. Aborting."
    exit 1
  fi

  local sql_size
  sql_size=$(wc -c < "$ACTIVE_TMP_SQL")
  if [[ "$sql_size" -lt 1024 ]]; then
    log "ERROR: Exported SQL file for '${target_db}' is suspiciously small (${sql_size} bytes). Aborting."
    exit 1
  fi

  if ! head -n 50 "$ACTIVE_TMP_SQL" | grep -Eq "(MySQL dump|CREATE TABLE|Table structure)"; then
    log "ERROR: Dump header validation failed for '${target_db}'! File content is not a valid MySQL dump."
    exit 1
  fi

  if ! tail -n 20 "$ACTIVE_TMP_SQL" | grep -q "Dump completed"; then
    log "ERROR: Dump completion footer missing for '${target_db}'! Dump may be truncated."
    exit 1
  fi

  log "Compressing '${target_db}' backup snapshot with Gzip..."
  gzip -9 -c "$ACTIVE_TMP_SQL" > "$ACTIVE_TMP_GZ"
  rm -f "$ACTIVE_TMP_SQL"
  ACTIVE_TMP_SQL=""

  if ! gzip -t "$ACTIVE_TMP_GZ"; then
    log "ERROR: Compressed backup for '${target_db}' failed gzip -t integrity verification! Aborting."
    exit 1
  fi

  local sha256_hash
  sha256_hash=$(sha256sum "$ACTIVE_TMP_GZ" | awk '{print $1}')
  printf '%s  %s\n' "$sha256_hash" "$out_filename" > "$ACTIVE_TMP_SHA"

  chgrp "$BACKUP_GID" "$ACTIVE_TMP_GZ" "$ACTIVE_TMP_SHA" 2>/dev/null || true
  chmod 0640 "$ACTIVE_TMP_GZ" "$ACTIVE_TMP_SHA"

  mv -f "$ACTIVE_TMP_GZ" "$final_file"
  mv -f "$ACTIVE_TMP_SHA" "$checksum_file"
  ACTIVE_TMP_GZ=""
  ACTIVE_TMP_SHA=""

  local final_size
  final_size=$(wc -c < "$final_file")
  log "SUCCESS: Backup created -> ${final_file} ($(( final_size / 1024 )) KB)"
  log "SHA-256 Checksum -> ${sha256_hash}"

  LAST_BACKUP_FILENAME="$out_filename"
  LAST_BACKUP_SIZE="$final_size"
  LAST_BACKUP_SHA="$sha256_hash"
}

# ---------------------------------------------------------------------------
# 3. Execute Primary (`kucet_cms`) and Event (`kucet_event`) Backups
# ---------------------------------------------------------------------------
PRIMARY_STATUS="FAILED"
backup_single_database "kucet_cms" "$DB_NAME_VAL" "$DB_HOST_VAL" "$DB_PORT_VAL" "$DB_USER_VAL" "$DB_PASS_VAL"
PRIMARY_STATUS="SUCCESS"
PRIMARY_FILENAME="$LAST_BACKUP_FILENAME"
PRIMARY_SIZE="$LAST_BACKUP_SIZE"
PRIMARY_SHA="$LAST_BACKUP_SHA"

if [[ "$BACKUP_INCLUDE_EVENT_DB" == "true" && -n "$EVENT_DB_NAME_VAL" && "$EVENT_DB_NAME_VAL" != "$DB_NAME_VAL" ]]; then
  EVENT_STATUS="FAILED"
  backup_single_database "kucet_event" "$EVENT_DB_NAME_VAL" "$EVENT_DB_HOST_VAL" "$EVENT_DB_PORT_VAL" "$EVENT_DB_USER_VAL" "$EVENT_DB_PASS_VAL"
  EVENT_STATUS="SUCCESS"
  EVENT_FILENAME="$LAST_BACKUP_FILENAME"
  EVENT_SIZE="$LAST_BACKUP_SIZE"
  EVENT_SHA="$LAST_BACKUP_SHA"
fi

# ---------------------------------------------------------------------------
# 4. Enforce Independent Retention ONLY After All Backups Succeed
# ---------------------------------------------------------------------------
enforce_prefix_retention "kucet_cms"
if [[ "$EVENT_STATUS" == "SUCCESS" ]]; then
  enforce_prefix_retention "kucet_event"
fi

BACKUP_SUCCEEDED=true
write_status_file "SUCCESS" ""
log "Backup cycle completed successfully at $(date '+%Y-%m-%d %H:%M:%S')."
