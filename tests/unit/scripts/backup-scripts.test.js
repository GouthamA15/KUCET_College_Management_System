import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';

const NIGHTLY_SCRIPT = path.resolve(process.cwd(), 'DEPLOYMENT_PACKAGE/SCRIPTS/nightly-backup.sh');
const OFFSITE_SCRIPT = path.resolve(process.cwd(), 'DEPLOYMENT_PACKAGE/SCRIPTS/offsite-backup.sh');

describe('Backup & Offsite Shell Scripts (Isolated Sandbox)', () => {
  let sandboxDir;
  let binDir;
  let backupDir;
  let envFile;
  let argsLog;

  beforeEach(() => {
    sandboxDir = path.join(os.tmpdir(), `kucet_sh_test_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
    binDir = path.join(sandboxDir, 'bin');
    backupDir = path.join(sandboxDir, 'backups');
    envFile = path.join(sandboxDir, '.env.production');
    argsLog = path.join(sandboxDir, 'invoked_args.log');

    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(backupDir, { recursive: true });

    fs.writeFileSync(
      envFile,
      [
        'DB_USER=backup_tester',
        'DB_PASSWORD=super_secret_test_pw',
        'DB_DATABASE=kucet_cms_test',
      ].join('\n')
    );
  });

  afterEach(() => {
    if (fs.existsSync(sandboxDir)) {
      fs.rmSync(sandboxDir, { recursive: true, force: true });
    }
  });

  function writeMockBin(name, scriptBody) {
    const target = path.join(binDir, name);
    fs.writeFileSync(target, `#!/usr/bin/env bash\n${scriptBody}\n`, { mode: 0o755 });
  }

  it('nightly-backup.sh dumps using --defaults-extra-file (no CLI password), validates gzip/footer, writes 0640 + status JSON', () => {
    writeMockBin('docker', 'exit 1'); // force host mysqldump path in sandbox
    writeMockBin(
      'mysqldump',
      `echo "$*" >> "${argsLog}"
if grep -q "super_secret_test_pw" <<< "$*"; then
  echo "LEAKED PASSWORD IN ARGS" >&2
  exit 99
fi
cat <<'SQL'
-- MySQL dump 10.13  Distrib 8.0.36, for Linux
CREATE TABLE t1 (id INT PRIMARY KEY);
INSERT INTO t1 VALUES (1),(2),(3);
-- ${'padding '.repeat(150)}
-- Dump completed on 2026-12-13  2:00:02
SQL`
    );

    const output = execFileSync('bash', [NIGHTLY_SCRIPT], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        ENV_FILE: envFile,
        DB_BACKUP_PATH: backupDir,
        BACKUP_GID: String(process.getgid ? process.getgid() : 1000),
      },
      encoding: 'utf8',
    });

    expect(output).toContain('SUCCESS: Backup created');
    const invoked = fs.readFileSync(argsLog, 'utf8');
    expect(invoked).toContain('--defaults-extra-file=');
    expect(invoked).not.toContain('super_secret_test_pw');

    const gzFiles = fs.readdirSync(backupDir).filter((f) => f.endsWith('.sql.gz'));
    expect(gzFiles).toHaveLength(1);
    const gzMode = fs.statSync(path.join(backupDir, gzFiles[0])).mode & 0o777;
    expect(gzMode).toBe(0o640);
    expect(fs.existsSync(path.join(backupDir, `${gzFiles[0]}.sha256`))).toBe(true);

    const status = JSON.parse(fs.readFileSync(path.join(backupDir, '.backup-status.json'), 'utf8'));
    expect(status.status).toBe('SUCCESS');
    expect(status.database).toBe('kucet_cms_test');
  });

  it('nightly-backup.sh rejects truncated dumps missing Dump completed footer and leaves no .tmp or partial backups', () => {
    writeMockBin('docker', 'exit 1');
    writeMockBin(
      'mysqldump',
      `cat <<'SQL'
-- MySQL dump 10.13
CREATE TABLE t1 (id INT);
-- ${'padding '.repeat(150)}
SQL`
    );

    let failed = false;
    try {
      execFileSync('bash', [NIGHTLY_SCRIPT], {
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          ENV_FILE: envFile,
          DB_BACKUP_PATH: backupDir,
        },
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (_err) {
      failed = true;
    }

    expect(failed).toBe(true);
    const leftFiles = fs.readdirSync(backupDir).filter((f) => f.endsWith('.sql.gz') || f.includes('.tmp_'));
    expect(leftFiles).toHaveLength(0);
    const status = JSON.parse(fs.readFileSync(path.join(backupDir, '.backup-status.json'), 'utf8'));
    expect(status.status).toBe('FAILED');
  });

  it('offsite-backup.sh reports not_configured when rclone config is missing, and ok when copy+check succeed', () => {
    fs.writeFileSync(path.join(backupDir, 'kucet_cms_2026-12-13_02-00-01.sql.gz'), 'gzbytes');
    fs.writeFileSync(path.join(backupDir, 'kucet_cms_2026-12-13_02-00-01.sql.gz.sha256'), 'hash  file');

    writeMockBin('rclone', 'exit 0');

    // 1. Missing rclone config -> non-zero + not_configured status
    let missingConfigFailed = false;
    try {
      execFileSync('bash', [OFFSITE_SCRIPT], {
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          DB_BACKUP_PATH: backupDir,
          RCLONE_CONFIG: path.join(sandboxDir, 'missing_rclone.conf'),
          ENV_FILE: envFile,
        },
        stdio: 'pipe',
      });
    } catch (_e) {
      missingConfigFailed = true;
    }
    expect(missingConfigFailed).toBe(true);
    const status1 = JSON.parse(fs.readFileSync(path.join(backupDir, '.offsite-status.json'), 'utf8'));
    expect(status1.status).toBe('not_configured');

    // 2. Valid rclone config + remote -> copy + check succeed -> status ok
    const rcloneConf = path.join(sandboxDir, 'rclone.conf');
    fs.writeFileSync(rcloneConf, '[kucet-offsite]\ntype = s3\n');
    writeMockBin(
      'rclone',
      `if [ "$1" = "listremotes" ]; then echo "kucet-offsite:"; exit 0; fi
if [ "$1" = "copy" ] || [ "$1" = "check" ]; then exit 0; fi
exit 1`
    );

    const out = execFileSync('bash', [OFFSITE_SCRIPT], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        DB_BACKUP_PATH: backupDir,
        RCLONE_CONFIG: rcloneConf,
        ENV_FILE: envFile,
        BACKUP_GID: String(process.getgid ? process.getgid() : 1000),
      },
      encoding: 'utf8',
    });
    expect(out).toContain('Offsite sync and verification successful');
    const status2 = JSON.parse(fs.readFileSync(path.join(backupDir, '.offsite-status.json'), 'utf8'));
    expect(status2.status).toBe('ok');
  });

  it('KUCET-BKP-02: nightly-backup.sh dumps BOTH kucet_cms and kucet_event without CLI passwords, enforces independent retention, and offsite-backup.sh syncs both', () => {
    const dualEnvFile = path.join(sandboxDir, '.env.dual');
    fs.writeFileSync(
      dualEnvFile,
      [
        'DB_USER=backup_tester',
        'DB_PASSWORD=super_secret_test_pw',
        'DB_DATABASE=kucet_cms',
        'EXPERIMENT_DB_USER=event_tester',
        'EXPERIMENT_DB_PASSWORD=event_secret_test_pw',
        'EXPERIMENT_DB_DATABASE=kucet_event',
      ].join('\n')
    );

    // Pre-seed old expired backups (>14 days) AND one sole old kucet_event backup to verify independent preservation
    const oldCms = path.join(backupDir, 'kucet_cms_2026-01-01_02-00-01.sql.gz');
    const oldCmsSha = `${oldCms}.sha256`;
    fs.writeFileSync(oldCms, 'old-cms');
    fs.writeFileSync(oldCmsSha, 'old-sha');
    const oldDate = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldCms, oldDate, oldDate);
    fs.utimesSync(oldCmsSha, oldDate, oldDate);

    writeMockBin('docker', 'exit 1');
    writeMockBin(
      'mysqldump',
      `echo "$*" >> "${argsLog}"
if grep -qE "super_secret_test_pw|event_secret_test_pw" <<< "$*"; then
  echo "LEAKED PASSWORD IN ARGS" >&2
  exit 99
fi
cat <<'SQL'
-- MySQL dump 10.13  Distrib 8.0.36, for Linux
CREATE TABLE t1 (id INT PRIMARY KEY);
INSERT INTO t1 VALUES (1),(2),(3);
-- ${'padding '.repeat(150)}
-- Dump completed on 2026-12-14  2:00:02
SQL`
    );

    const output = execFileSync('bash', [NIGHTLY_SCRIPT], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        ENV_FILE: dualEnvFile,
        DB_BACKUP_PATH: backupDir,
        BACKUP_GID: String(process.getgid ? process.getgid() : 1000),
      },
      encoding: 'utf8',
    });

    expect(output).toContain("kucet_cms");
    expect(output).toContain("kucet_event");
    const invoked = fs.readFileSync(argsLog, 'utf8');
    expect(invoked).not.toContain('super_secret_test_pw');
    expect(invoked).not.toContain('event_secret_test_pw');

    const files = fs.readdirSync(backupDir);
    const cmsFiles = files.filter((f) => f.startsWith('kucet_cms_') && f.endsWith('.sql.gz'));
    const eventFiles = files.filter((f) => f.startsWith('kucet_event_') && f.endsWith('.sql.gz'));
    // Expired old kucet_cms was pruned, latest kucet_cms kept; kucet_event created + sha256 sidecar
    expect(cmsFiles).toHaveLength(1);
    expect(eventFiles).toHaveLength(1);
    expect(fs.existsSync(path.join(backupDir, `${eventFiles[0]}.sha256`))).toBe(true);

    const status = JSON.parse(fs.readFileSync(path.join(backupDir, '.backup-status.json'), 'utf8'));
    expect(status.status).toBe('SUCCESS');
    expect(status.database).toBe('kucet_cms');
    expect(status.eventDatabase).toBe('kucet_event');
    expect(status.eventStatus).toBe('SUCCESS');

    // Offsite script must include both kucet_cms_* and kucet_event_* in copy + check
    const rcloneConf = path.join(sandboxDir, 'rclone.conf');
    const rcloneArgsLog = path.join(sandboxDir, 'rclone_args.log');
    fs.writeFileSync(rcloneConf, '[kucet-offsite]\ntype = crypt\n');
    writeMockBin(
      'rclone',
      `echo "$*" >> "${rcloneArgsLog}"
if [ "$1" = "listremotes" ]; then echo "kucet-offsite:"; exit 0; fi
if [ "$1" = "copy" ] || [ "$1" = "check" ]; then exit 0; fi
exit 1`
    );

    const offsiteOut = execFileSync('bash', [OFFSITE_SCRIPT], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        DB_BACKUP_PATH: backupDir,
        RCLONE_CONFIG: rcloneConf,
        ENV_FILE: dualEnvFile,
        BACKUP_GID: String(process.getgid ? process.getgid() : 1000),
      },
      encoding: 'utf8',
    });
    expect(offsiteOut).toContain('2 local archives verified on remote');
    const rcloneArgs = fs.readFileSync(rcloneArgsLog, 'utf8');
    expect(rcloneArgs).toContain('kucet_event_*.sql.gz');
  });

  it('KUCET-SEC-01: nightly-backup.sh Docker container path streams --defaults-extra-file over stdin without CLI password args', () => {
    const dockerArgsLog = path.join(sandboxDir, 'docker_args.log');
    writeMockBin(
      'docker',
      `if [ "$1" = "ps" ]; then echo "kucet-cms-db"; exit 0; fi
if [ "$1" = "exec" ]; then
  echo "$*" >> "${dockerArgsLog}"
  if grep -q "super_secret_test_pw" <<< "$*"; then
    echo "LEAKED PASSWORD IN DOCKER EXEC ARGS" >&2
    exit 99
  fi
  cat >/dev/null
  cat <<'SQL'
-- MySQL dump 10.13  Distrib 8.0.36, for Linux
CREATE TABLE t1 (id INT PRIMARY KEY);
INSERT INTO t1 VALUES (1),(2),(3);
-- ${'padding '.repeat(150)}
-- Dump completed on 2026-12-14  2:00:02
SQL
  exit 0
fi
exit 1`
    );

    const output = execFileSync('bash', [NIGHTLY_SCRIPT], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        ENV_FILE: envFile,
        DB_BACKUP_PATH: backupDir,
        BACKUP_GID: String(process.getgid ? process.getgid() : 1000),
      },
      encoding: 'utf8',
    });

    expect(output).toContain('SUCCESS: Backup created');
    const dockerArgs = fs.readFileSync(dockerArgsLog, 'utf8');
    expect(dockerArgs).toContain('--defaults-extra-file=');
    expect(dockerArgs).not.toContain('super_secret_test_pw');
    // Ensure container shell does NOT use `exec mysqldump` (which bypasses EXIT trap and leaks /tmp/.my.backup.* file)
    const scriptBody = fs.readFileSync(NIGHTLY_SCRIPT, 'utf8');
    expect(scriptBody).not.toMatch(/\bexec\s+mysqldump\b/);
  });

  it('KUCET-BKP-02: retention pruning does NOT execute when kucet_event backup fails after kucet_cms succeeds', () => {
    const dualEnvFile = path.join(sandboxDir, '.env.dual-fail');
    fs.writeFileSync(
      dualEnvFile,
      [
        'DB_USER=backup_tester',
        'DB_PASSWORD=super#secret;with"chars',
        'DB_DATABASE=kucet_cms',
        'EXPERIMENT_DB_DATABASE=kucet_event',
      ].join('\n')
    );

    // Pre-seed an expired kucet_cms backup that MUST NOT be pruned if the cycle fails
    const oldCms = path.join(backupDir, 'kucet_cms_2026-01-01_02-00-01.sql.gz');
    fs.writeFileSync(oldCms, 'old-cms');
    const oldDate = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldCms, oldDate, oldDate);

    writeMockBin('docker', 'exit 1');
    writeMockBin(
      'mysqldump',
      `# Succeed for kucet_cms, fail for kucet_event
if grep -q "kucet_event" <<< "$*"; then
  echo "Simulated event DB dump failure" >&2
  exit 2
fi
cat <<'SQL'
-- MySQL dump 10.13  Distrib 8.0.36, for Linux
CREATE TABLE t1 (id INT PRIMARY KEY);
INSERT INTO t1 VALUES (1);
-- ${'padding '.repeat(150)}
-- Dump completed on 2026-12-14  2:00:02
SQL`
    );

    let failed = false;
    try {
      execFileSync('bash', [NIGHTLY_SCRIPT], {
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          ENV_FILE: dualEnvFile,
          DB_BACKUP_PATH: backupDir,
          BACKUP_GID: String(process.getgid ? process.getgid() : 1000),
        },
        stdio: 'pipe',
      });
    } catch (_e) {
      failed = true;
    }

    expect(failed).toBe(true);
    // Expired backup was preserved because the multi-DB backup cycle failed
    expect(fs.existsSync(oldCms)).toBe(true);
    const status = JSON.parse(fs.readFileSync(path.join(backupDir, '.backup-status.json'), 'utf8'));
    expect(status.status).toBe('FAILED');
    expect(status.databases.primary.status).toBe('SUCCESS');
    expect(status.databases.event.status).toBe('FAILED');
  });

  it('KUCET-SEC-01: real container sh -c option-file pattern uses 0600 perms, escapes special chars, and cleans up on error (no exec bypass)', () => {
    const captureCnf = path.join(sandboxDir, 'captured_cnf.txt');
    const captureMode = path.join(sandboxDir, 'captured_mode.txt');
    const tmpTrackDir = path.join(sandboxDir, 'container_tmp');
    fs.mkdirSync(tmpTrackDir, { recursive: true });

    // Extract the exact container sh -c body semantics and execute it with real bash/sh against a mock mysqldump
    writeMockBin(
      'mysqldump',
      `# Parse --defaults-extra-file=<path> from first arg
CNF_ARG="\${1#--defaults-extra-file=}"
stat -c '%a' "$CNF_ARG" > "${captureMode}" 2>/dev/null || stat -f '%Lp' "$CNF_ARG" > "${captureMode}"
cp "$CNF_ARG" "${captureCnf}"
if [ "\${FAIL_DUMP:-0}" = "1" ]; then
  exit 2
fi
echo "-- MySQL dump ok ($2)"`
    );

    // 1. Success case with special characters in password (`\\` and `"`)
    const shSnippet = `
      set -e
      umask 077
      CNF=$(mktemp "${tmpTrackDir}/.my.backup.XXXXXX")
      cleanup_cnf() { rm -f "$CNF"; }
      trap cleanup_cnf EXIT INT TERM
      cat > "$CNF"
      mysqldump --defaults-extra-file="$CNF" "$1"
    `;

    const cnfPayload = `[client]\nuser="backup_user"\npassword="pw\\\\with\\"quotes#and$chars"\n`;
    const out = execFileSync('sh', ['-c', shSnippet, '_', 'kucet_event'], {
      input: cnfPayload,
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, FAIL_DUMP: '0' },
      encoding: 'utf8',
    });

    expect(out).toContain('kucet_event');
    expect(fs.readFileSync(captureMode, 'utf8').trim()).toBe('600');
    expect(fs.readFileSync(captureCnf, 'utf8')).toContain('password="pw\\\\with\\"quotes#and$chars"');
    expect(fs.readdirSync(tmpTrackDir)).toHaveLength(0);

    // 2. Failure case: trap must still scrub option file
    let threw = false;
    try {
      execFileSync('sh', ['-c', shSnippet, '_', 'kucet_event'], {
        input: cnfPayload,
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, FAIL_DUMP: '1' },
        stdio: 'pipe',
      });
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
    expect(fs.readdirSync(tmpTrackDir)).toHaveLength(0);
  });

  it('KUCET-BKP-02: verify-restore-drill.mjs refuses production targets, aliases, and TiDB URLs (synthetic config only)', () => {
    const drillScript = path.resolve(process.cwd(), 'scripts/deployment/verify-restore-drill.mjs');
    const refusalCases = [
      { RESTORE_DRILL_TARGET: 'production-vps', DB_DATABASE: 'kucet_restore_drill', DB_HOST: '127.0.0.1' },
      { RESTORE_DRILL_TARGET: 'staging', DB_DATABASE: 'KUCET_EVENT', DB_HOST: '127.0.0.1' },
      { RESTORE_DRILL_TARGET: 'staging', DB_DATABASE: 'kucet_restore_drill', DB_HOST: 'DB' },
      {
        RESTORE_DRILL_TARGET: 'staging',
        DB_DATABASE: 'kucet_restore_drill',
        DB_HOST: '127.0.0.1',
        MYSQL_URL: 'mysql://u:p@gateway01.ap-southeast-1.prod.aws.tidbcloud.com:4000/kucet_cms',
      },
    ];

    for (const extraEnv of refusalCases) {
      let exitCode = 0;
      let stderr = '';
      try {
        execFileSync('node', [drillScript], {
          env: { ...process.env, ...extraEnv },
          stdio: 'pipe',
          encoding: 'utf8',
        });
      } catch (err) {
        exitCode = err.status;
        stderr = err.stderr?.toString() || '';
      }
      expect(exitCode).toBe(2);
      expect(stderr).toContain('REFUSAL:');
    }
  });

  it('verify-restore-drill.mjs provisions database_backup_logs & audit_logs and closes getDb() pool cleanly', () => {
    const drillSource = fs.readFileSync(
      path.resolve(process.cwd(), 'scripts/deployment/verify-restore-drill.mjs'),
      'utf8'
    );
    expect(drillSource).toContain('CREATE TABLE database_backup_logs');
    expect(drillSource).toContain('CREATE TABLE audit_logs');
    expect(drillSource).toContain("FROM database_backup_logs WHERE filename = ?");
    expect(drillSource).toContain("FROM audit_logs WHERE action = ? AND target_id = ?");
    expect(drillSource).toContain('await getDb().end()');
    expect(drillSource).toContain('process.exit(0)');
  });

  it('KUCET-BKP-02: offsite-backup.sh pruning preserves the sole valid remote archive per prefix', () => {
    fs.writeFileSync(path.join(backupDir, 'kucet_cms_2026-12-14_02-00-01.sql.gz'), 'gzbytes');
    fs.writeFileSync(path.join(backupDir, 'kucet_cms_2026-12-14_02-00-01.sql.gz.sha256'), 'hash  file');
    const rcloneConf = path.join(sandboxDir, 'rclone.conf');
    const rcloneDeleteLog = path.join(sandboxDir, 'rclone_delete.log');
    fs.writeFileSync(rcloneConf, '[kucet-offsite]\ntype = crypt\n');

    writeMockBin(
      'rclone',
      `if [ "$1" = "listremotes" ]; then echo "kucet-offsite:"; exit 0; fi
if [ "$1" = "copy" ] || [ "$1" = "check" ]; then exit 0; fi
if [ "$1" = "lsf" ]; then
  if grep -q "kucet_cms" <<< "$*"; then echo "kucet_cms_2026-12-14_02-00-01.sql.gz"; fi
  exit 0
fi
if [ "$1" = "delete" ]; then echo "$*" >> "${rcloneDeleteLog}"; exit 0; fi
exit 1`
    );

    execFileSync('bash', [OFFSITE_SCRIPT], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        DB_BACKUP_PATH: backupDir,
        RCLONE_CONFIG: rcloneConf,
        ENV_FILE: envFile,
        OFFSITE_PRUNE_ENABLED: 'true',
        BACKUP_GID: String(process.getgid ? process.getgid() : 1000),
      },
      stdio: 'pipe',
    });

    // Only 1 remote file existed -> rclone delete must NOT have been called
    expect(fs.existsSync(rcloneDeleteLog)).toBe(false);
  });

  it('KUCET-INF-01: Compose and operational health scripts run authenticated SELECT 1 via MYSQL_PWD', () => {
    const filesToCheck = [
      'DEPLOYMENT_PACKAGE/docker-compose.yml',
      'DEPLOYMENT_PACKAGE/docker-compose.staging.yml',
      'DEPLOYMENT_PACKAGE/SCRIPTS/health-check.sh',
      'DEPLOYMENT_PACKAGE/SCRIPTS/staging-health-check.sh',
      'DEPLOYMENT_PACKAGE/SCRIPTS/nightly-cleanup.sh',
    ];

    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(content).toContain('SELECT 1');
      expect(content).toContain('MYSQL_PWD=');
      expect(content).not.toMatch(/mysqladmin ping -h localhost\s*(\|\||>|$)/m);
    }
  });
});
