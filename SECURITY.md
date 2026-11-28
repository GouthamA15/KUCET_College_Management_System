# Security Policy — KUCET College Management System

## 1. Student Data & Sensitive Information Rules

1. **Zero Student PII in Git:** Real student names, hall-ticket/roll numbers paired with identity details, mobile numbers, personal email addresses, residential addresses, Aadhaar numbers, APAAR IDs, photographs, signatures, fee records, and marks exports MUST NEVER be committed to any Git branch, tag, stash, or pull request.
2. **Authoritative Storage Only:** Production student data must reside strictly in approved encrypted databases (TiDB / MySQL) and access-controlled media storage (`/var/www/kucet-storage` or configured private object storage).
3. **Synthetic Test Data Mandate:** All unit, integration, and E2E tests (`tests/`) and documentation examples (`DOCUMENTATION/`) must use synthetic placeholder values (e.g., `SYNTHETIC STUDENT ALPHA`, `9000000101`, `example.com`). Never copy production rows or reconciliation JSON/CSV exports into test fixtures.
4. **Exports & Reports Outside the Repository:** Generated student Excel (`.xlsx`), CSV (`.csv`), SQL dumps (`.sql`), and PDF batch exports must be written to temporary/external private directories outside the Git tree and deleted or secured with strict filesystem permissions (`chmod 700`).
5. **Private Institutional Assets:** Principal signatures, seals, and raw ID card templates must never be stored in `public/` or tracked in Git.

## 2. Automated Preventive Controls

- **`.gitignore` Exclusions:** Blocks raw student datasets (`src/lib/data/reconciled-students-*.json`, `*EAPCET*`, `*RECONCILIATION*`, `college_db*.sql`, `*.sqlite*`, `.env*`, `scratch_*.js`, `principal-sign*`).
- **Pre-Commit Security Hook (`.husky/pre-commit`):**
  - Automatically installed when running `npm install` (`npm run prepare`).
  - Runs `node scripts/security/scan-student-data.mjs --staged --check-gitignore` and `gitleaks protect --staged --redact=100 --config .gitleaks.toml` (when `gitleaks` is installed) before every commit.
  - Do not bypass pre-commit checks with `--no-verify`.
- **CI/CD Security Gates:**
  - `.github/workflows/student-data-security.yml` scans PR diffs, full repository contents, and Git history using redacted checks without uploading scanned data artifacts.
  - `.github/workflows/ci.yml` and `.github/workflows/deploy.yml` enforce the `security-gate` job as a hard prerequisite before builds or production deployments.

### Developer Setup Checklist

```bash
npm install          # Installs dependencies and activates .husky/pre-commit
npm run security:scan
```

Optional (recommended) local secret scanner installation:
- Install `gitleaks` (`>= 8.30.1`) so staged commits are verified by both `scan-student-data.mjs` and `gitleaks` locally.

## 3. Handling Accidental Commits or Suspected Exposure

1. **Before Pushing:**
   - Unstage immediately (`git reset HEAD <file>`), remove the file from disk or relocate it outside the repo, and amend/drop the unpushed local commit.
2. **After Pushing to GitHub:**
   - Immediately notify repository administrators (`GouthamA15` and core maintainers).
   - Rotate any exposed credentials/tokens/secrets immediately.
   - Purge contaminated commits from all branches using `git-filter-repo --sensitive-data-removal`, force-push rewritten references, and submit a GitHub Support sensitive-data-removal & cache-purge request.
3. **Collaborator Re-Clone Procedure After History Rewrite:**
   - **NEVER** `git pull`, `git merge`, or `git push` from an old local clone created prior to a history rewrite.
   - Archive any unrelated uncommitted local patches as plain diffs (`git diff > ~/my-work.patch`), delete or move the contaminated clone, and obtain a fresh clone:

```bash
git clone https://github.com/GouthamA15/KUCET_College_Management_System.git
cd KUCET_College_Management_System
npm install
```

## 4. Reporting a Security Issue

Report suspected student-data exposures or security vulnerabilities privately to the repository owner (`GouthamA15`) and institutional project maintainers without posting student PII or secret contents in public issues, pull requests, or CI logs.
