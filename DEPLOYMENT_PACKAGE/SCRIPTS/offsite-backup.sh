#!/usr/bin/env bash
# =============================================================================
# KUCET CMS — Offsite Cloud Backup & Verification Script (3-2-1 Rule)
# Syncs verified local backups from /var/kucet-db-backup to an independent
# encrypted rclone destination and records status in .offsite-status.json.
# =============================================================================
set +x
set -eu
set -o pipefail 2>/dev/null || true

LOCAL_BACKUP_DIR="${DB_BACKUP_PATH:-/var/kucet-db-backup}"
REMOTE_NAME="${OFFSITE_REMOTE_NAME:-kucet-offsite}"
REMOTE_DIR="${OFFSITE_REMOTE_DIR:-cms-backups}"
BACKUP_GID="${BACKUP_GID:-1001}"
OFFSITE_RETENTION_DAYS="${OFFSITE_RETENTION_DAYS:-30}"
OFFSITE_PRUNE_ENABLED="${OFFSITE_PRUNE_ENABLED:-false}"
ENV_FILE="${ENV_FILE:-/var/www/kucet-cms/.env.production}"
STATUS_FILE="$LOCAL_BACKUP_DIR/.offsite-status.json"
LOCK_FILE="$LOCAL_BACKUP_DIR/.offsite.lock"
START_EPOCH=$(date +%s)
OFFSITE_SUCCEEDED=false
STATUS_RECORDED=false

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [OFFSITE_BACKUP] $*"
}

read_env_key() {
  local key="$1"
  local file="$2"
  grep -E "^${key}=" "$file" 2>/dev/null | tail -n 1 | cut -d '=' -f2- | tr -d '\r' | sed -E 's/^["'\''](.*)["'\'']$/\1/' || true
}

if [[ -f "$ENV_FILE" ]]; then
  BACKUP_ALERT_WEBHOOK_URL="${BACKUP_ALERT_WEBHOOK_URL:-$(read_env_key BACKUP_ALERT_WEBHOOK_URL "$ENV_FILE")}"
fi

write_offsite_status() {
  local status="$1"
  local err_msg="${2:-}"
  local files_synced="${3:-0}"
  local duration_ms=$(( ($(date +%s) - START_EPOCH) * 1000 ))
  local tmp_file
  tmp_file=$(mktemp "${STATUS_FILE}.tmp.XXXXXX" 2>/dev/null || echo "${STATUS_FILE}.tmp.$$")
  local safe_err
  safe_err=$(printf '%s' "$err_msg" | tr '\n' ' ' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')
  STATUS_RECORDED=true

  cat > "$tmp_file" <<EOF
{
  "status": "${status}",
  "remote": "${REMOTE_NAME}:${REMOTE_DIR}",
  "filesSynced": ${files_synced},
  "error": "${safe_err}",
  "durationMs": ${duration_ms},
  "updatedAt": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
}
EOF
  chgrp "$BACKUP_GID" "$tmp_file" 2>/dev/null || true
  chmod 0640 "$tmp_file" 2>/dev/null || true
  mv -f "$tmp_file" "$STATUS_FILE" 2>/dev/null || true
}

send_alert() {
  local msg="$1"
  if [[ -n "${BACKUP_ALERT_WEBHOOK_URL:-}" ]]; then
    local safe_msg
    safe_msg=$(printf '%s' "$msg" | tr '\n' ' ' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')
    curl -sS --max-time 10 -X POST \
      -H "Content-Type: application/json" \
      -d "{\"text\":\"${safe_msg}\"}" \
      "$BACKUP_ALERT_WEBHOOK_URL" >/dev/null 2>&1 || true
  fi
}

cleanup() {
  local exit_code=$?
  rm -f "$LOCK_FILE" || true
  if [[ $exit_code -ne 0 && "$OFFSITE_SUCCEEDED" != "true" && "$STATUS_RECORDED" != "true" && -d "$LOCAL_BACKUP_DIR" ]]; then
    write_offsite_status "error" "Offsite sync terminated unexpectedly (exit ${exit_code})" "0"
    send_alert "CRITICAL: KUCET offsite backup terminated unexpectedly on $(hostname) (exit ${exit_code})."
  fi
}
trap cleanup EXIT INT TERM

log "Starting Offsite Sync (${REMOTE_NAME}:${REMOTE_DIR})..."

if [[ ! -d "$LOCAL_BACKUP_DIR" ]]; then
  log "ERROR: Local backup directory not found: $LOCAL_BACKUP_DIR"
  exit 1
fi

# Wait/abort if active local backup/restore lock exists
BACKUP_LOCK="$LOCAL_BACKUP_DIR/.backup.lock"
if [[ -f "$BACKUP_LOCK" ]]; then
  LOCK_AGE=$(( $(date +%s) - $(stat -c %Y "$BACKUP_LOCK" 2>/dev/null || echo 0) ))
  if [[ "$LOCK_AGE" -lt 900 ]]; then
    log "ERROR: Active backup/restore lock detected (${LOCK_AGE}s). Deferring offsite sync."
    write_offsite_status "degraded" "Deferred due to active backup/restore lock" "0"
    exit 1
  fi
fi

# Prevent overlapping offsite sync runs
if [[ -f "$LOCK_FILE" ]]; then
  OFF_AGE=$(( $(date +%s) - $(stat -c %Y "$LOCK_FILE" 2>/dev/null || echo 0) ))
  if [[ "$OFF_AGE" -lt 3600 ]]; then
    log "ERROR: Another offsite sync is already running (${OFF_AGE}s)."
    exit 1
  fi
  rm -f "$LOCK_FILE"
fi
printf '{"pid":%s,"timestamp":%s}\n' "$$" "$(date +%s)" > "$LOCK_FILE"

if ! command -v rclone >/dev/null 2>&1; then
  log "ERROR: rclone is not installed."
  write_offsite_status "not_configured" "rclone binary not installed" "0"
  send_alert "ALERT: KUCET offsite backup failed — rclone not installed on $(hostname)."
  exit 1
fi

RCLONE_CONF_PATH="${RCLONE_CONFIG:-${HOME:-/root}/.config/rclone/rclone.conf}"
if [[ ! -f "$RCLONE_CONF_PATH" ]]; then
  log "ERROR: rclone config not found at $RCLONE_CONF_PATH"
  write_offsite_status "not_configured" "Missing rclone configuration file" "0"
  send_alert "ALERT: KUCET offsite backup failed — missing rclone config on $(hostname)."
  exit 1
fi

if ! rclone listremotes | grep -qx "${REMOTE_NAME}:"; then
  log "ERROR: Configured remote '${REMOTE_NAME}:' not found in rclone configuration."
  write_offsite_status "not_configured" "Remote ${REMOTE_NAME} not configured in rclone" "0"
  send_alert "ALERT: KUCET offsite backup failed — remote ${REMOTE_NAME} missing on $(hostname)."
  exit 1
fi

LOCAL_COUNT=$(find "$LOCAL_BACKUP_DIR" -maxdepth 1 -type f \( -name "kucet_cms_*.sql.gz" -o -name "kucet_event_*.sql.gz" -o -name "db_*.sql.gz" \) 2>/dev/null | grep -c . || true)
if [[ "$LOCAL_COUNT" -eq 0 ]]; then
  log "WARNING: No local backup archives found to sync."
  write_offsite_status "degraded" "No local backup archives available to upload" "0"
  exit 1
fi

# Upload only finalized backups and checksum sidecars (never temporary files or locks)
if ! rclone copy "$LOCAL_BACKUP_DIR" "${REMOTE_NAME}:${REMOTE_DIR}" \
  --include "kucet_cms_*.sql.gz" \
  --include "kucet_cms_*.sql.gz.sha256" \
  --include "kucet_event_*.sql.gz" \
  --include "kucet_event_*.sql.gz.sha256" \
  --include "db_*.sql.gz" \
  --include "db_*.sql.gz.sha256" \
  --retries 3 \
  --retries-sleep 5s; then
  log "ERROR: Offsite upload failed!"
  write_offsite_status "error" "rclone copy failed" "0"
  send_alert "CRITICAL: KUCET offsite backup upload failed on $(hostname)."
  exit 1
fi

# Verify uploaded objects against local files
if ! rclone check "$LOCAL_BACKUP_DIR" "${REMOTE_NAME}:${REMOTE_DIR}" \
  --one-way \
  --include "kucet_cms_*.sql.gz" \
  --include "kucet_cms_*.sql.gz.sha256" \
  --include "kucet_event_*.sql.gz" \
  --include "kucet_event_*.sql.gz.sha256" \
  --include "db_*.sql.gz" \
  --include "db_*.sql.gz.sha256"; then
  log "ERROR: Offsite integrity verification (rclone check) failed!"
  write_offsite_status "error" "Offsite integrity check failed after upload" "0"
  send_alert "CRITICAL: KUCET offsite backup verification failed on $(hostname)."
  exit 1
fi

if [[ "$OFFSITE_PRUNE_ENABLED" == "true" ]]; then
  log "Applying remote retention policy (>${OFFSITE_RETENTION_DAYS} days) with newest-copy protection..."
  prune_remote_prefix() {
    local pat="$1"
    local remote_files
    remote_files=$(rclone lsf "${REMOTE_NAME}:${REMOTE_DIR}" --files-only --include "$pat" 2>/dev/null | sort -r || true)
    local remote_count
    remote_count=$(printf '%s\n' "$remote_files" | grep -c . || true)
    if [[ "$remote_count" -le 1 ]]; then
      log "Preserving sole remote snapshot for '${pat}' (skipping prune)."
      return 0
    fi
    local latest_remote
    latest_remote=$(printf '%s\n' "$remote_files" | head -n 1)
    rclone delete "${REMOTE_NAME}:${REMOTE_DIR}" --min-age "${OFFSITE_RETENTION_DAYS}d" \
      --include "$pat" \
      --include "${pat}.sha256" \
      --exclude "$latest_remote" \
      --exclude "${latest_remote}.sha256" \
      --exclude "*_emergency_pre_restore*" || log "WARNING: Remote retention cleanup encountered an issue for ${pat}."
  }
  prune_remote_prefix "kucet_cms_*.sql.gz"
  prune_remote_prefix "kucet_event_*.sql.gz"
fi

OFFSITE_SUCCEEDED=true
write_offsite_status "ok" "" "$LOCAL_COUNT"
log "Offsite sync and verification successful (${LOCAL_COUNT} local archives verified on remote)."
