# Security Incident Remediation Report: Student PII Exposure & Git History Purge

**Document Classification:** Internal Engineering & Institutional Security Record (Strictly Redacted — Zero PII / Zero Secrets)  
**Incident Date:** October 22, 2026 – November 28, 2026  
**Remediation Date:** November 28, 2026  
**Repository:** `GouthamA15/KUCET_College_Management_System`  
**Affected Primary Branches:** `main`, `testvanilla`  
**Repository Visibility at Time of Incident:** Public (`forks_count: 0`, `default_branch: main`)

---

## 1. Executive Summary

During development of the Student ID Card generation module on **October 22, 2026**, a reconciled institutional dataset containing **425 student records** (`src/lib/data/reconciled-students-2026.json`, 350,767 bytes, 8,927 lines) was committed directly to the `testvanilla` development line and merged into `main`. Although the application service (`src/services/identity/IDCardDataService.js`) was refactored to query TiDB/MySQL via Drizzle ORM on **October 23, 2026**, the static JSON file remained tracked in both `main` and `testvanilla` and across Git history.

A comprehensive full-history and working-tree security audit across all **25,779 unique path-referenced Git objects** (`9,126` scanned non-media blobs across `2,092` pre-rewrite reachable commits) uncovered:
1. The primary incident dataset (`src/lib/data/reconciled-students-2026.json`).
2. **9 additional historical files** previously deleted from `HEAD` but still present in Git commit history (database SQL dumps containing student/staff records, student intake CSV/XLSX spreadsheets, a committed `.env.local`, and two database scratch scripts containing hardcoded DB connection strings).
3. **15 tracked unit test files** containing real student fields/records copied from `reconciled-students-2026.json`.
4. **3 local untracked/ignored data-generation scripts** containing hardcoded student PII (quarantined and removed from the active workspace).
5. External workstation directories (`~/Downloads/`, `../CMS temp/`, `../CMS main/`) containing pre-existing spreadsheets and historical DB backups outside active Git tracking (inventoried for operator disposition).

Before mutating history, a complete verified mirror backup and Git bundle were captured outside the workspace. History was rewritten using **`git-filter-repo` 2.47.0** with `--sensitive-data-removal`, purging all **10 sensitive files** from all commits and sanitizing all real student PII records inside the **15 unit test files** using **47 deterministic text-replacement rules**. Permanent multi-layer preventive controls (`.gitignore` hardening, staged pre-commit hooks, Node PII/secret scanner, Gitleaks custom ruleset, CI/deploy security gates, and repository security policy) were implemented and verified.

---

## 2. Root Cause & Timeline

| Timestamp (IST / UTC+05:30) | Commit SHA (Pre-Rewrite) | Event Description |
| :--- | :--- | :--- |
| `2026-01-14T16:42:55+05:30` | `66f71002c572cd6c6d68ae891186e88378eb0dd3` | Initial historical commit introducing `DB/college_db_cse_2023_students.sql`, `2024-25 BATCH.csv`, and `.env.local` (earliest contaminated commit rewritten during purge). |
| `2026-01-15` – `2026-02-05` | `97918f62`, `9d57b3f4`, `238160b5`, `7a03883f`, `d86408a2`, `88882492` | Additional DB SQL dumps (`college_db.sql`, `college_db_patch_v8.sql`) and intake workbooks (`Book1.xlsx`, `~$Book1.xlsx`) were committed and subsequently deleted from working tree in follow-up commits without rewriting Git history. |
| `2026-08-25` – `2026-08-29` | `815c4263`, `2fae6cb7` | `scratch_alter_fks.js` and `scratch_dump.js` with hardcoded TiDB database credentials existed temporarily in commit history before deletion. |
| `2026-10-22T13:56:35+05:30` | `b772cfc8bd80b32d30b40820ddacf9b534467808` | `src/lib/data/reconciled-students-2026.json` (425 student records) was committed to serve as a prototype data source imported by `src/services/identity/IDCardDataService.js`. |
| `2026-10-23T06:54:58+05:30` | `8299599ccd49c8d257edc09d812800f3207150ef` | `IDCardDataService.js` was migrated to live Drizzle ORM TiDB/MySQL queries, removing runtime dependency on the JSON file; however, `reconciled-students-2026.json` was not deleted and remained in `testvanilla` and `main`. |
| `2026-11-28` | Pre-rewrite `main`: `e2837a80...` / `testvanilla`: `0a090eaa...` | Security incident audit, mirror backup, full-history `git-filter-repo` purge, PII sanitization in tests, security scanner & CI gate rollout, rewritten force-push, and verification completed. |

---

## 3. Redacted Incident Inventory

### A. Confirmed Exposed Files Purged from Git History (10 Paths)

| # | Historical File Path | Max Blob Size | Historical Scope |Aggregate Redacted Finding Counts | Introducing / Modifying Pre-Rewrite Commits |
| :-: | :--- | ---: | :--- | :--- | :--- |
| 1 | `src/lib/data/reconciled-students-2026.json` | 350,767 B | Present in pre-rewrite `main` & `testvanilla` `HEAD` | 425 student records; 424 unique mobile numbers; 426 roll matches; 2,550 PII JSON key matches | `b772cfc8` (introduced) |
| 2 | `college_db_patch_v8.sql` | 634,562 B | Deleted from `HEAD`, present in history | 3 SQL student/staff `INSERT` blocks; 2,085 phone hits; 4,199 roll matches; 8 personal email hits | `238160b5` (deleted in `eabcd8dd`) |
| 3 | `college_db.sql` | 339,140 B | Deleted from `HEAD`, present in history | Up to 4 SQL student `INSERT` blocks; 1,656 phone hits; 3,324 roll matches; 6 email hits | `9d57b3f4`, `3151352f`, `b8c08de6`, `624ed7e3` |
| 4 | `DB/college_db_cse_2023_students.sql` | 109,944 B | Deleted from `HEAD`, present in history | Up to 828 phone hits; 829 roll matches; 2 email hits | `66f71002`, `4435d3bf`, `97918f62` (deleted in `8402df2c`) |
| 5 | `2024-25 BATCH.csv` | 16,368 B | Deleted from `HEAD`, present in history | 415 lines; 410 phone matches; 410 roll matches | `66f71002`, `a21a66ff` |
| 6 | `Book1.xlsx` | 15,376 B | Deleted from `HEAD`, present in history | 50 phone matches; 52 roll matches | `7a03883f`, `4f12acd2`, `d86408a2`, `88882492` |
| 7 | `~$Book1.xlsx` | 165 B | Deleted from `HEAD`, present in history | Excel lock/owner temporary artifact alongside `Book1.xlsx` | `7a03883f`, `4f12acd2`, `54e3d082` |
| 8 | `.env.local` | 162 B | Deleted from `HEAD`, present in history | Local environment configuration secrets | `66f71002`, `97918f62` (deleted in `9f94f31f`) |
| 9 | `scratch_alter_fks.js` | Scratch | Deleted from `HEAD`, present in history | Hardcoded database URI credentials | `815c4263`, `2fae6cb7` |
| 10 | `scratch_dump.js` | Scratch | Deleted from `HEAD`, present in history | Hardcoded database URI credentials | `815c4263`, `2fae6cb7` |

### B. Unit Test Files Sanitized Across History (15 Tracked Files)

Real student attributes (8 student records originally sourced from `reconciled-students-2026.json` plus one lateral fixture record) embedded inside test fixtures were scrubbed across all Git history revisions using **47 `--replace-text` rules** replacing real PII with clearly labeled synthetic test values (preserving all test assertions and passing all 223 unit test suites):

- `tests/unit/admission-blood-group-and-excel-export.test.js`
- `tests/unit/admission-bridge/sidebar-redesign-individual-fields.test.js`
- `tests/unit/api/staff/admission-finalize-area-status.test.js`
- `tests/unit/api/staff/first-year-apaar-monitoring.test.js`
- `tests/unit/pdf/id-card-layout-correction-regression.test.js`
- `tests/unit/pdf/id-card-pdf-pipeline.test.js`
- `tests/unit/pdf/id-card-refinement-rendering.test.js`
- `tests/unit/pdf/render-visual-card.test.js`
- `tests/unit/pdf/six-id-card-formats.test.js`
- `tests/unit/pdf/student-id-alignment-and-excel-integration.test.js`
- `tests/unit/roll-number/scanner-three-formats.test.js`
- `tests/unit/services/id-cards/bulk-id-card-service.test.js`
- `tests/unit/services/id-cards/id-card-data-service.test.js`
- `tests/unit/services/id-cards/id-card-photo-embedding.test.js`
- `tests/unit/services/id-cards/id-card-qr-payload.test.js`

### C. Local & External Workstation Copies Audited

| Location | Status | Action Taken |
| :--- | :--- | :--- |
| `scripts/build_reconciliation_data.cjs`, `scripts/generate_id_card_excel.cjs`, `scripts/build_high_quality_id_card_workbook.py` (gitignored workspace scripts) | Quarantined & Removed | Moved out of active repo into `chmod 700` private recovery directory (`/home/admino/.kucet-cms-security-backup-20261128/local-scripts-quarantine/`). |
| `ADMISSION-2026 EAPCET.xlsx`, `ADMISSION-2026 EAPCET.xlsx.csv`, `KUCET_STUDENT_ID_CARD_RECONCILIATION_2026*.xlsx*` (untracked workspace root during initial scan) | Removed from Workspace | Not present in active synced repository root; excluded permanently via `.gitignore`. |
| `backups/college_db_pre_0039.sql.gz` (262,166 B, gitignored pre-migration DB archive) | Preserved (Untracked) | Kept untouched per institutional DB backup retention decision; ignored by `.gitignore`. |
| `.env`, `.env.production` (gitignored local environment files) | Preserved (Untracked) | Kept untouched locally; verified gitignored and blocked if force-staged. |
| `../CMS temp/kucet_cms_backup.sql`, `../CMS temp/.next/standalone/kucet_cms_backup.sql` (721,330 B) | Untouched External Copy | Documented for manual operator archival/deletion outside this repo. |
| `../CMS main/` (legacy `master` working copy at `2d56695`) | Untouched External Clone | Must be deleted or freshly re-cloned from cleaned origin (`git clone`). |
| `/home/admino/Downloads/ADMISSION-2026 EAPCET.xlsx*`, `/home/admino/Downloads/Data collection/.git` | Untouched External Data | Outside repository scope; left untouched per operator direction. |

---

## 4. Recovery Backup & Git History Rewrite Record

Before modifying any Git objects or references:
- **Private Backup Location:** `/home/admino/.kucet-cms-security-backup-20261128/` (`chmod 700`, `btrfs` local filesystem, NOT pushed to any remote).
- **Backup Artifacts Verified:**
  - `repo-mirror.git` (complete `--mirror` clone; passed `git fsck --full`).
  - `repo-all-refs.bundle` (complete bundle of all 17 original refs including `refs/stash`; passed `git bundle verify`).
  - `original-refs.txt` and `exposed-commits.txt` preserving original SHA-1 checkpoints.
- **Tool Used:** `git-filter-repo` version `2.47.0` with `--sensitive-data-removal --no-fetch`.
- **Filter Scope Summary:** `10` paths excluded (`--invert-paths`), `47` PII text replacements (`--replace-text`), rewriting `1,994` of `2,008` commits across filtered history without losing any legitimate application source code, Drizzle migrations, or user-staged changes.

### Commit SHA Rewrite Mapping (For GitHub Support & Collaborator Verification)

| Reference / Milestone | Original Pre-Rewrite SHA | Rewritten Clean Base SHA | Notes |
| :--- | :--- | :--- | :--- |
| First Changed Commit | `66f71002c572cd6c6d68ae891186e88378eb0dd3` | `87e157f754be8c63c929c150adffd129d866de4a` | Earliest commit containing exposed files |
| `refs/heads/main` (rewritten pre-remediation base) | `e2837a80bf41f42cadc5569c900eb19fe91d2c2a` | `0af786d41f714fee6608f541204890f0d4d3d0d2` | Followed by Phase VII security hardening merge |
| `refs/heads/testvanilla` (rewritten pre-remediation base) | `0a090eaa32607f6aa395fc86a1c937e3b06a63d6` | `6aee40a6c9756bd05659862f9dbbf86465349d10` | Followed by Phase VII security commits |
| `refs/heads/master` | `797cde64232c6d39669348f57f91492ba2ba19b7` | `aeb780ad6dbf241fa801415e5f78c8f19679f621` | Local mirror ref |

---

## 5. GitHub-Hosted Residual Exposure Assessment & Support Request

Because GitHub maintains internal Git object caches, pull request virtual refs (`refs/pull/*/head`), CDN/raw views, and server-side packfiles independently of branch force-pushes, **force-pushing `main` and `testvanilla` does not by itself purge GitHub's internal storage or cached commit URLs**. We do not claim server-side GitHub storage/CDN purging until GitHub Support confirms completion.

### Audited GitHub Remote Surface
- **Pull Requests:** `137` closed/merged historical PRs (`0` open); `14` created since October 22, 2026. Historical PR diffs/refs can retain unreachable objects until GitHub Support runs GC.
- **GitHub Actions Runs & Artifacts:** `2,985` total runs; `92` stored artifacts (`71` `playwright-report`, `21` `deploy-log-*`); `3` Actions caches (`Linux-playwright-*` browser cache and `node-cache-Linux-x64-npm-*` dependency cache — no student datasets in caches).
- **Releases & GitHub Pages:** `0` releases; GitHub Pages returned `404 Not Found` (not enabled).
- **Forks:** `0` public forks on GitHub.
- **Git LFS:** Not configured / `0` LFS objects.
- **Residual Automated Branches (`admin` action needed):** `origin/copilot/fix-build-and-verify-job` (`8c604c2733e0d86d94e3fc4d9cb28f1eed8e05fa`) and `origin/copilot/fix-failing-github-actions-job` (`2203d555ac10a749e4b895608caa04bb96dfdff3`) descend from pre-rewrite Jan–Feb 2026 history and require deletion by a repository owner (`GouthamA15`) or PR cleanup before GitHub server GC.

### Ready-to-Submit GitHub Support Request Template

Submit at `https://support.github.com` under **Security -> Remove sensitive data from a repository**:

```text
Subject: Sensitive Personal Data Exposure Removal Request — GouthamA15/KUCET_College_Management_System

Repository: GouthamA15/KUCET_College_Management_System (Public)
Branches Force-Pushed with Rewritten History: main, testvanilla
Tool Used: git-filter-repo 2.47.0 (--sensitive-data-removal)

Please purge cached views, invalidate CDN/raw caches, expire historical pull request diffs/refs containing the purged commits, and run server-side Git garbage collection (GC) for the following removed sensitive files containing student personal data and leaked environment/database credentials:

Purged File Paths:
- src/lib/data/reconciled-students-2026.json
- college_db_patch_v8.sql
- college_db.sql
- DB/college_db_cse_2023_students.sql
- 2024-25 BATCH.csv
- Book1.xlsx
- ~$Book1.xlsx
- .env.local
- scratch_alter_fks.js
- scratch_dump.js

Additional Sanitized Paths Across History (via --replace-text):
- tests/unit/admission-blood-group-and-excel-export.test.js
- tests/unit/admission-bridge/sidebar-redesign-individual-fields.test.js
- tests/unit/api/staff/admission-finalize-area-status.test.js
- tests/unit/api/staff/first-year-apaar-monitoring.test.js
- tests/unit/pdf/id-card-layout-correction-regression.test.js
- tests/unit/pdf/id-card-pdf-pipeline.test.js
- tests/unit/pdf/id-card-refinement-rendering.test.js
- tests/unit/pdf/render-visual-card.test.js
- tests/unit/pdf/six-id-card-formats.test.js
- tests/unit/pdf/student-id-alignment-and-excel-integration.test.js
- tests/unit/roll-number/scanner-three-formats.test.js
- tests/unit/services/id-cards/bulk-id-card-service.test.js
- tests/unit/services/id-cards/id-card-data-service.test.js
- tests/unit/services/id-cards/id-card-photo-embedding.test.js
- tests/unit/services/id-cards/id-card-qr-payload.test.js

First Changed Commit (git-filter-repo):
66f71002c572cd6c6d68ae891186e88378eb0dd3 87e157f754be8c63c929c150adffd129d866de4a

Pre/Post Rewrite Branch Mapping:
- refs/heads/main: e2837a80bf41f42cadc5569c900eb19fe91d2c2a -> 0af786d41f714fee6608f541204890f0d4d3d0d2 (plus post-rewrite security remediation commit)
- refs/heads/testvanilla: 0a090eaa32607f6aa395fc86a1c937e3b06a63d6 -> 6aee40a6c9756bd05659862f9dbbf86465349d10 (plus post-rewrite security remediation commit)

Affected Pull Requests: 137 total closed PRs (14 created since 2026-10-22)
Git LFS Used: No (0 LFS objects)

Before GC runs, the repository owner will also delete any remaining unpurged Copilot branches (copilot/fix-build-and-verify-job, copilot/fix-failing-github-actions-job) so no refs retain ancestor commits of 66f71002c572cd6c6d68ae891186e88378eb0dd3.
```

---

## 6. Required GitHub Owner (`GouthamA15`) Actions & Credential Rotation

Because the push credential used during automated remediation (`Sannith-Hack`) holds `push: true` and `admin: false` permissions, the repository owner (`GouthamA15`) must complete these repository-admin tasks:

1. **Delete Legacy Pre-Rewrite Branches:** Remove `copilot/fix-build-and-verify-job` (`8c604c27`) and `copilot/fix-failing-github-actions-job` (`2203d555`) via GitHub UI -> **Branches** so no remote branch references old commits prior to GitHub Support GC.
2. **Submit GitHub Support Sensitive-Data Removal Ticket:** Use the template in Section 5 above and purge legacy Actions artifacts older than `2026-11-28` if desired under **Actions -> Caches / Artifacts**.
3. **Enable Repository Secret Scanning & Push Protection:** Go to **Settings -> Code security -> Secret scanning** and enable **Secret scanning** and **Push protection**.
4. **Enforce Branch Protection / Rulesets on `main` and `testvanilla`:**
   - Enable **Require status checks to pass before merging** and mark `Student PII & Secret Scan (Redacted)` (`.github/workflows/student-data-security.yml`), `Student Data & Secret Security Gate` (`ci.yml`), and `build-and-test` as required checks.
   - Disallow force-pushes and branch deletions once post-remediation migration completes.
5. **Consider Making the Repository Private:** KUCET CMS is an institutional production system; switching visibility to **Private** adds defense-in-depth alongside code/data gates.
6. **Mandatory Credential Rotation:** Rotate all credentials previously present in historical `.env.local` (`66f71002`/`97918f62`), `scratch_alter_fks.js` (`815c4263`), and `scratch_dump.js` (`815c4263`), specifically:
   - TiDB Cloud SQL database user password (`DB_PASSWORD` / `DATABASE_URL`).
   - Any reused `JWT_SECRET`, `CERTIFICATE_SECRET`, `ENCRYPTION_KEY`, Brevo SMTP/API keys, or Cloudinary API secrets that overlapped with January–August 2026 local `.env*` files.

---

## 7. Permanent Technical Safeguards Implemented

| Layer | Control File | Enforcement Mechanism |
| :--- | :--- | :--- |
| **Git Exclusions** | `.gitignore` | Blocks `src/lib/data/`, `reconciled-students-*.json`, `*EAPCET*`, `*RECONCILIATION*`, `college_db*.sql`, `.env.local`, `*.xlsx*`, `*.csv`, `backups/`, `principal-sign*`, and unapproved scripts under `/scripts/*` (while allowlisting `!scripts/security/**`). |
| **Custom PII/Secret Scanner** | `scripts/security/scan-student-data.mjs` (`npm run security:scan`, `npm run security:scan:staged`) | Zero-output-leakage scanner blocking prohibited paths, binary spreadsheets, JSON/CSV student PII arrays, SQL `INSERT` dumps, non-synthetic mobile numbers paired with student/roll context, `.gitignore` security rule deletions, and database/API credentials. |
| **Gitleaks Ruleset** | `.gitleaks.toml` (Gitleaks v8.30.1, `--redact=100`) | RE2-compatible custom rules (`kucet-student-pii-json-record`, `kucet-student-phone-json-field`, `kucet-sql-student-data-dump`, `kucet-student-roll-phone-export`, `kucet-db-connection-uri-with-password`) combined with built-in secret detectors. |
| **Pre-Commit Hook** | `.husky/pre-commit` | Automatically blocks any staged commit triggering `scan-student-data.mjs --staged --check-gitignore` or `gitleaks protect --staged --redact=100` prior to commit creation. |
| **Dedicated Security Workflow** | `.github/workflows/student-data-security.yml` | Runs on every push/PR to `main`, `master`, and `testvanilla`; verifies SHA-256 checksum of `gitleaks` v8.30.1, executes `scan-student-data.mjs --all`, `--diff`, `gitleaks dir --redact=100`, and `gitleaks git --redact=100` across full history (`fetch-depth: 0`). |
| **CI & Deploy Gates** | `.github/workflows/ci.yml`, `.github/workflows/deploy.yml` | Added blocking `security-gate` jobs (`needs: security-gate`) ahead of tests and production VPS deployment (`DEPLOYMENT_PACKAGE/SCRIPTS/deploy.sh`). |
| **Documentation & Policy** | `SECURITY.md`, `README.md` | Establishes synthetic-only test data policy, zero-static-PII invariant, secret disclosure workflow, and re-clone discipline. |

---

## 8. Application Dependency & Runtime Audit

A full code audit of `src/` verified that **no application runtime code, React component, API route, or build step depends on `src/lib/data/reconciled-students-2026.json` or any file under `src/lib/data/`**:
- `src/services/identity/IDCardDataService.js` retrieves single and bulk student records exclusively from TiDB/MySQL tables (`students`, `studentPersonalDetails`, `studentImages`) via Drizzle ORM and resolves storage assets cleanly.
- `src/services/admission/id-card/BulkIdCardService.js` and `src/app/api/staff/id-cards/**` operate purely on database queries and persistent asset storage.
- Removing `src/lib/data/reconciled-students-2026.json` breaks zero runtime or test behaviors.

---

## 9. Collaborator Re-Clone & Local Cleanup Instructions

**Every collaborator with an existing local clone MUST discard their old clone and re-clone fresh.** Merging, pulling without rebase, or pushing from an old local clone will re-inject contaminated pre-rewrite commit objects back into GitHub.

```bash
# 1. Back up any uncommitted local work safely as plain patch/files outside the repo
# 2. Remove old clone (after backing up untracked .env files if needed)
mv KUCET_College_Management_System KUCET_College_Management_System.old-remove-me

# 3. Fresh clone from GitHub and install Husky git hooks
git clone https://github.com/GouthamA15/KUCET_College_Management_System.git
cd KUCET_College_Management_System
npm install
npm run prepare

# 4. Run local security checks before committing
npm run security:scan:staged
npm run security:scan
```

---

## 10. Verification Summary Checklist

- **Mirror Recovery Backup (`repo-mirror.git` & `repo-all-refs.bundle`):** `git fsck --full` and `git bundle verify` passed prior to rewrite.
- **History Rewrite Purge Check (`test-clean.git`):** `0` occurrences of all 10 excluded file paths across all commits and objects (`25,151` path-referenced objects scanned); `0` leaked student phone hits in committed blobs.
- **Scanner & Gitleaks Checks:** `node scripts/security/scan-student-data.mjs --all` passed (`1,415` files, `0` violations); `gitleaks git --redact=100 --config .gitleaks.toml .` scanned `1,689` commits (`no leaks found`); CI-simulated `gitleaks dir --redact=100` (`no leaks found`).
- **Pre-Commit Hook Negative Test:** Verified `.husky/pre-commit` blocks staged synthetic JSON matching `src/lib/data/reconciled-students-*.json` and PII keys with non-zero exit code and zero PII printed to terminal output.
- **Application Quality & Test Suite:** `npm run lint` passed (0 errors), `npm run db:check` passed, and `npm run test:unit` passed **223 / 223 test files (2,385 / 2,385 tests)**.
