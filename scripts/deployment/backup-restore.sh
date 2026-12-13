#!/usr/bin/env bash
# =============================================================================
# KUCET CMS — Disaster Recovery & Backup CLI Tool
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

ACTION=${1:-backup}
BACKUP_FILE=${2:-""}
RESTORE_TARGET=${3:-""}
CONFIRM_DB=${4:-""}

echo "========================================="
echo "KUCET CMS — Disaster Recovery Tool"
echo "Action: ${ACTION}"
echo "========================================="

if [ "$ACTION" == "backup" ]; then
  echo "Executing manual backup procedure..."
  cd "$ROOT_DIR"
  npx tsx --tsconfig jsconfig.json src/db/backup.js
elif [ "$ACTION" == "restore" ]; then
  if [ -z "$BACKUP_FILE" ] || [ -z "$RESTORE_TARGET" ] || [ -z "$CONFIRM_DB" ]; then
    echo "❌ Error: Backup filename, explicit target, and target DB confirmation are required."
    echo "Usage: ./scripts/deployment/backup-restore.sh restore <filename.sql.gz> <local|development|staging|production-vps|production-tidb> <target_database_name>"
    exit 1
  fi
  echo "Restoring database snapshot from ${BACKUP_FILE} into target=${RESTORE_TARGET} (${CONFIRM_DB})..."
  cd "$ROOT_DIR"
  BACKUP_FILENAME="$BACKUP_FILE" RESTORE_TARGET="$RESTORE_TARGET" CONFIRM_DB="$CONFIRM_DB" npx tsx --tsconfig jsconfig.json -e "
    import { DatabaseBackupService } from './src/services/backup/DatabaseBackupService.js';
    async function run() {
      const res = await DatabaseBackupService.restoreBackup({
        filename: process.env.BACKUP_FILENAME,
        adminEmail: 'CLI_ADMIN',
        confirmPhrase: 'RESTORE',
        target: process.env.RESTORE_TARGET,
        confirmTargetDatabase: process.env.CONFIRM_DB
      });
      console.log('Restoration completed:', res);
    }
    run().catch(e => { console.error('Restore failed:', e); process.exit(1); });
  "
  echo "✅ Restoration completed."
else
  echo "Invalid action. Use 'backup' or 'restore'."
  exit 1
fi
