#!/usr/bin/env node
/**
 * KUCET CMS Student Data, Export & Secret Prevention Scanner
 *
 * Scans staged commits, explicit file lists, git diffs, or the entire tracked
 * repository for accidental commits of student PII, institutional spreadsheets,
 * SQL data dumps, private signatures/templates, or credentials.
 *
 * Security invariant: Never prints matched PII values, phone numbers, names,
 * emails, or secrets to stdout/stderr. Reports file paths, rule IDs, and
 * aggregate match counts only.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();

const BLOCKED_PATH_PATTERNS = [
  { id: 'blocked-reconciled-student-json', rx: /(^|\/)reconciled-students-.*\.json$/i },
  { id: 'blocked-src-lib-data-export', rx: /^src\/lib\/data\/.*\.(json|csv|xlsx|xls|sql)$/i },
  { id: 'blocked-eapcet-export', rx: /eapcet.*\.(csv|xlsx|xls|json)$/i },
  { id: 'blocked-reconciliation-sheet', rx: /reconciliation.*\.(csv|xlsx|xls|json|bak)$/i },
  { id: 'blocked-student-spreadsheet', rx: /(^|\/)(2024-25 BATCH\.csv|Book1\.xlsx|~\$.*\.xlsx?)$/i },
  { id: 'blocked-database-dump', rx: /(^|\/)(college_db.*\.sql|DB\/.*\.sql|.*_students\.sql|.*\.sql\.bak|.*\.dump|.*\.sqlite3?|.*\.db)$/i },
  { id: 'blocked-env-secret-file', rx: /(^|\/)\.env($|\.(?!example$|staging\.example$|production\.template$).+)/i },
  { id: 'blocked-private-signature', rx: /(^|\/).*principal-sign.*\.png$/i },
  { id: 'blocked-id-template', rx: /(^|\/)(KUCE&T 2026\.jpeg|.*official-id-card-template.*)$/i },
  { id: 'blocked-scratch-script', rx: /(^|\/)(scratch[^/]*\.(js|cjs|mjs|py)|temp_[^/]*\.js)$/i },
  { id: 'blocked-backup-file', rx: /(^backups\/.*|\.(bak|backup|sql\.gz|dump\.gz))$/i },
];

const DATA_EXPORT_EXTS = new Set([
  '.json', '.csv', '.tsv', '.xlsx', '.xls', '.sql', '.dump', '.sqlite', '.sqlite3', '.db',
]);

const BINARY_MEDIA_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.mp4', '.mp3', '.woff', '.woff2', '.ttf', '.eot', '.svg',
]);

const SYNTHETIC_PHONE_PREFIXES = [
  '9000000', '987654321', '9999999', '8888888', '7777777', '912345678',
];

const RE_INDIAN_PHONE = /(?<!\d)([6-9]\d{9})(?!\d)/g;
const RE_KUCET_ROLL = /\b\d{2}567[A-Za-z]?\d{2,4}[A-Za-z]?\b/gi;
const RE_PII_JSON_KEYS = /"(?:studentName|fatherName|motherName|studentPhone|studentAddress|correspondenceAddress|admissionFormName|hallTicket(?:No|Number)?|aadhaar(?:No|Number)?|parentPhone|guardianName)"\s*:/gi;
const RE_PERSONAL_EMAIL = /[A-Za-z0-9._%+-]+@(?:gmail|yahoo|outlook|hotmail|rediffmail|icloud|protonmail|live)\.[A-Za-z]{2,}/gi;
const RE_SQL_PII_INSERT = /INSERT\s+INTO\s+`?(?:students|student_personal_details|student_admission_drafts|student_academic_background|cse_2023_students|clerks|staff_accounts|fee_payments|scholarship|scholarship_legacy)`?\s+(?:\([^)]+\)\s+)?VALUES/gi;

const SECRET_RULES = [
  { id: 'secret-aws-key', rx: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: 'secret-private-key', rx: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g },
  { id: 'secret-github-token', rx: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { id: 'secret-brevo-key', rx: /\bxkeysib-[A-Za-z0-9-]{20,}\b/g },
  { id: 'secret-supabase-key', rx: /\bsbp_[A-Za-z0-9]{20,}\b/g },
  { id: 'secret-cloudinary-url', rx: /cloudinary:\/\/[0-9]{6,}:[A-Za-z0-9_-]+@[A-Za-z0-9_-]+/g },
  {
    id: 'secret-db-uri-creds',
    rx: /(?:mysql|postgres(?:ql)?|redis|mongodb(?:\+srv)?):\/\/[A-Za-z0-9._%-]{1,64}:[^@\s'"]{6,128}@(?!localhost|127\.0\.0\.1|redis|db|example\.com|dummy|your_host)[A-Za-z0-9.-]+/gi,
  },
];

const PERSONAL_EMAIL_ALLOWLIST = new Set([
  'src/lib/developers.js',
  'src/db/backup.js',
  'DOCUMENTATION/architecture/production-resilience-and-monitoring.md',
  'tests/unit/api/admin/institutional-roles-management.test.js',
  'tests/unit/navigation/coordinator-navigation.test.js',
  'tests/unit/academic/first-year-coordinator-coverage.test.js',
  '.gitleaks.toml',
  'scripts/security/scan-student-data.mjs',
  'docs/security/STUDENT_DATA_EXPOSURE_REMEDIATION.md',
]);

const SYNTHETIC_FILE_ALLOWLIST = [
  /^tests\//,
  /^DOCUMENTATION\//,
  /^docs\/security\//,
  /^\.gitleaks\.toml$/,
  /^scripts\/security\/scan-student-data\.mjs$/,
];

const ENV_TEMPLATE_ALLOWLIST = new Set([
  '.env.example',
  'DEPLOYMENT_PACKAGE/.env.production.template',
]);

function gitExec(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
}

function gitReadBuffer(spec) {
  return execFileSync('git', ['show', spec], { cwd: ROOT, maxBuffer: 50 * 1024 * 1024 });
}

function isAllowlistedForSynthetic(relPath, allowlist) {
  return allowlist.some((rx) => rx.test(relPath));
}

function isSyntheticPhone(phone) {
  return SYNTHETIC_PHONE_PREFIXES.some((prefix) => phone.startsWith(prefix)) || new Set(phone).size <= 2;
}

function countNonSyntheticPhones(text) {
  const matches = text.match(RE_INDIAN_PHONE) || [];
  const uniqueNonSynth = new Set();
  for (const ph of matches) {
    if (!isSyntheticPhone(ph)) {
      uniqueNonSynth.add(ph);
    }
  }
  return uniqueNonSynth.size;
}

function inspectJsonStudentDataset(text) {
  try {
    const parsed = JSON.parse(text);
    const records = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.students)
        ? parsed.students
        : Array.isArray(parsed?.data)
          ? parsed.data
          : null;
    if (!records || records.length < 2) return 0;
    let studentLike = 0;
    for (const item of records) {
      if (!item || typeof item !== 'object') continue;
      const keys = Object.keys(item).map((k) => k.toLowerCase());
      const hasName = keys.some((k) => ['studentname', 'admissionformname', 'fullname', 'name'].includes(k));
      const hasPii = keys.some((k) =>
        ['studentphone', 'fathername', 'studentaddress', 'correspondenceaddress', 'aadhaar', 'aadhaarno', 'hallticketno'].includes(k),
      );
      if (hasName && hasPii) {
        studentLike++;
      }
    }
    return studentLike;
  } catch {
    return 0;
  }
}

function scanBuffer(relPath, buf) {
  const findings = [];
  const norm = relPath.replace(/\\/g, '/');
  const ext = path.extname(norm).toLowerCase();

  for (const rule of BLOCKED_PATH_PATTERNS) {
    if (rule.rx.test(norm)) {
      findings.push({ rule: rule.id, count: 1, detail: 'prohibited sensitive file path' });
    }
  }

  if (norm === 'package-lock.json' || norm.startsWith('drizzle/meta/') || BINARY_MEDIA_EXTS.has(ext)) {
    return findings;
  }

  // Reject binary spreadsheets or SQLite containers anywhere in tracked code unless explicitly synthetic fixture
  if (['.xlsx', '.xls', '.sqlite', '.sqlite3', '.db'].includes(ext) && !norm.startsWith('tests/fixtures/')) {
    findings.push({ rule: 'prohibited-binary-data-file', count: 1, detail: `unexpected ${ext} data file` });
    return findings;
  }

  if (buf.subarray(0, 4096).includes(0)) {
    return findings;
  }

  const text = buf.toString('utf8');

  if (ext === '.json') {
    const studentCount = inspectJsonStudentDataset(text);
    if (studentCount >= 2 && !norm.startsWith('tests/fixtures/')) {
      findings.push({ rule: 'student-dataset-json', count: studentCount, detail: 'structured student PII records' });
    }
  }

  if (ext === '.csv' && !norm.startsWith('tests/fixtures/')) {
    const nonSynthPhones = countNonSyntheticPhones(text);
    const rolls = (text.match(RE_KUCET_ROLL) || []).length;
    const emails = (text.match(RE_PERSONAL_EMAIL) || []).length;
    if (nonSynthPhones >= 2 || (rolls >= 2 && (nonSynthPhones >= 1 || emails >= 2))) {
      findings.push({
        rule: 'student-dataset-csv',
        count: Math.max(nonSynthPhones, rolls, emails),
        detail: 'CSV with student identifiers/contacts',
      });
    }
  }

  if (ext === '.sql') {
    const sqlInserts = (text.match(RE_SQL_PII_INSERT) || []).length;
    const nonSynthPhones = countNonSyntheticPhones(text);
    if (sqlInserts > 0 || nonSynthPhones >= 2) {
      findings.push({
        rule: 'sql-student-data-dump',
        count: Math.max(sqlInserts, nonSynthPhones),
        detail: 'SQL dump containing student/staff records',
      });
    }
  }

  const nonSynthPhones = countNonSyntheticPhones(text);
  const piiKeyHits = (text.match(RE_PII_JSON_KEYS) || []).length;
  const rollHits = (text.match(RE_KUCET_ROLL) || []).length;

  if (!isAllowlistedForSynthetic(norm, SYNTHETIC_FILE_ALLOWLIST)) {
    if (nonSynthPhones >= 2 || (nonSynthPhones >= 1 && (piiKeyHits >= 1 || rollHits >= 1))) {
      findings.push({
        rule: 'non-synthetic-student-phone-pii',
        count: nonSynthPhones,
        detail: 'non-synthetic mobile number paired with PII context',
      });
    }
  } else if (norm.startsWith('tests/') && nonSynthPhones >= 1 && piiKeyHits >= 2) {
    findings.push({
      rule: 'real-phone-in-test-fixture',
      count: nonSynthPhones,
      detail: 'non-synthetic mobile number paired with student PII keys in test',
    });
  }

  if (!PERSONAL_EMAIL_ALLOWLIST.has(norm)) {
    const emailMatches = new Set((text.match(RE_PERSONAL_EMAIL) || []).map((e) => e.toLowerCase()));
    if (emailMatches.size >= 3 && (DATA_EXPORT_EXTS.has(ext) || nonSynthPhones >= 1 || rollHits >= 1)) {
      findings.push({
        rule: 'personal-email-dataset',
        count: emailMatches.size,
        detail: 'multiple personal email addresses in dataset',
      });
    }
  }

  if (!ENV_TEMPLATE_ALLOWLIST.has(norm) && !norm.startsWith('tests/') && !norm.startsWith('DOCUMENTATION/')) {
    for (const sr of SECRET_RULES) {
      const m = text.match(sr.rx);
      if (m && m.length > 0) {
        findings.push({ rule: sr.id, count: m.length, detail: 'credential or private key pattern' });
      }
    }
  }

  return findings;
}

function checkGitignoreInvariants() {
  const giPath = path.join(ROOT, '.gitignore');
  if (!fs.existsSync(giPath)) {
    return [{ rule: 'missing-gitignore', count: 1, detail: '.gitignore is missing' }];
  }
  const content = fs.readFileSync(giPath, 'utf8');
  const required = [
    'src/lib/data/reconciled-students-*.json',
    'principal-sign',
    'college_db*.sql',
    '*.xlsx.bak',
    '.env.local',
  ];
  const missing = required.filter((token) => !content.includes(token));
  if (missing.length > 0) {
    return [{ rule: 'gitignore-invariant-missing', count: missing.length, detail: `missing rules: ${missing.join(', ')}` }];
  }
  return [];
}

function getTargetFiles(args) {
  if (args.includes('--staged')) {
    const out = gitExec(['diff', '--cached', '--name-only', '--diff-filter=ACMR']);
    return { mode: 'staged', files: out.split(/\r?\n/).filter(Boolean) };
  }
  const diffIdx = args.indexOf('--diff');
  if (diffIdx !== -1 && args[diffIdx + 1]) {
    const range = args[diffIdx + 1];
    const out = gitExec(['diff', '--name-only', '--diff-filter=ACMR', range]);
    return { mode: 'files', files: out.split(/\r?\n/).filter(Boolean) };
  }
  const filesIdx = args.indexOf('--files');
  if (filesIdx !== -1) {
    return { mode: 'files', files: args.slice(filesIdx + 1).filter(Boolean) };
  }
  const out = gitExec(['ls-files']);
  return { mode: 'all', files: out.split(/\r?\n/).filter(Boolean) };
}

function main() {
  const args = process.argv.slice(2);
  const checkGi = args.includes('--check-gitignore') || args.includes('--all');
  const { mode, files } = getTargetFiles(args);

  const violations = [];
  if (checkGi) {
    for (const f of checkGitignoreInvariants()) {
      violations.push({ file: '.gitignore', ...f });
    }
  }

  let scannedCount = 0;
  for (const rel of files) {
    let buf;
    try {
      if (mode === 'staged') {
        buf = gitReadBuffer(`:${rel}`);
      } else {
        const abs = path.join(ROOT, rel);
        if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
        buf = fs.readFileSync(abs);
      }
    } catch {
      continue;
    }
    scannedCount++;
    for (const finding of scanBuffer(rel, buf)) {
      violations.push({ file: rel, ...finding });
    }
  }

  if (violations.length > 0) {
    console.error(`[SECURITY SCAN FAILED] Mode=${mode} | Files scanned=${scannedCount} | Violations=${violations.length}`);
    for (const v of violations) {
      console.error(`  - [BLOCKED] ${v.file} | rule=${v.rule} | count=${v.count} | ${v.detail}`);
    }
    console.error('Commit/pipeline blocked to prevent student PII or secret exposure. Actual record contents are intentionally redacted.');
    process.exit(1);
  }

  console.info(`[SECURITY SCAN PASSED] Mode=${mode} | Files scanned=${scannedCount} | Violations=0`);
}

main();
