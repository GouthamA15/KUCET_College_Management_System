# Active Known Issues, Limitations & Technical Debt Inventory

## 1. Active Known Issues Inventory

This document tracks identified architectural constraints, unresolved system behaviors, and operational limits across the KUCET Management System.

```mermaid
flowchart TD
    Issue1[PDF Generation Memory Spikes] --> Workaround1[Limit Batch Size to 50 & Stream Response]
    Issue2[Render Ephemeral Filesystem] --> Workaround2[Enforce Cloudinary Provider on PaaS]
    Issue3[Cloudflare 100s Gateway Timeout] --> Workaround3[Use Tailscale IP for Bulk Imports]
    Issue4[Upstash Redis Free Quota Throttling] --> Workaround4[Self-Hosted Docker Redis Fallback]
```

### Known Defect & Constraint Catalog

| Defect / Limitation | Impacted Subsystem | Root Cause | Severity | Current Mitigation |
| :--- | :--- | :--- | :--- | :--- |
| **1. PDF Batch Heap Spikes** | PDF Generator (`puppeteer` / HTML-to-PDF) | High memory consumption when compiling 500+ hall ticket PDFs concurrently. | High | Enforce batch pagination (max 50 cards/batch) and apply 4GB swap space. |
| **2. Ephemeral Storage Loss** | Render Staging (`*.onrender.com`) | Render container disk resets on deploy; uploaded files in `/app/public/uploads` disappear. | Medium | Use `NEXT_PUBLIC_STORAGE_TYPE=cloudinary` on Render PaaS staging. |
| **3. Cloudflare Import Timeout** | Bulk Excel Student Import | Cloudflare drops HTTP connections exceeding 100 seconds on large Excel files (>3,000 rows). | Medium | Import via direct VPS IP or Tailscale WireGuard ingress (`client_max_body_size 0`). |
| **4. Redis Rate Limit Throttling** | Authentication Rate Limiter | Upstash free tier hits daily API call limits during mass student registration surges. | Low | Fall back to self-hosted Redis container (`REDIS_URL=redis://redis:6379`). |

---

## 2. Technical Debt Inventory

1. **Legacy Storage Key Paths in Database**: Historical database records contain paths created prior to the `kucet/` namespace standardization (`requests/pfp/...` instead of `kucet/requests/pfp/...`). Handled dynamically by path normalizers in `getAssetUrl()`.
2. **Audit Log Table Indexing**: The `audit_logs` table lacks Range partitioning by timestamp, causing slow query performance when auditing logs older than 6 months.
3. **Synchronous Email Delivery on Student Approval**: Approving student requests sends transactional Brevo emails synchronously within the API thread rather than delegating to an asynchronous worker queue.

---

## 3. Operational Limits Specification

To ensure operational stability, the system enforces the following quantitative limits:

| System Parameter | Hard Limit | Enforcement Point | Violation Consequence |
| :--- | :--- | :--- | :--- |
| **Image File Size** | 1,048,576 bytes (1MB) | Client Canvas / `LocalStorageProvider` | `HTTP 400`: File too large |
| **Document File Size** | 10,485,760 bytes (10MB) | API Route Validation | `HTTP 400`: Document payload limit exceeded |
| **MySQL Connection Pool** | 150 Active Connections | `kucet.cnf` / Drizzle Pool | `HTTP 500`: `ECONNREFUSED` / Pool Exhausted |
| **PDF Generation Page Limit** | 50 Pages per Request | Hall Ticket / Transcript API | `HTTP 422`: Batch limit exceeded |
| **Login Rate Limit** | 5 Attempts per 15 Minutes | Redis Rate Limiter | `HTTP 429`: Too Many Requests |

---

## 4. Production Bug & Security Audit Register (Dec 2026 Pull & Phase II)

*(Audited across commit range `4bf6fc09..1ba6f3af` on `testvanilla`)*

### 4.1 Audit Issue Register (Updated Post-Remediation)

| Issue ID | Title | Category | Severity | Priority | Status | Affected Module & Files |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **AUD-001** | Public Student SSR Page Still Exposes `father_name` & `maskedMobile` | Security | High | P1 | **Resolved** | `src/app/public/student/[rollno]/page.js` |
| **AUD-002** | `FullAttendanceExportPDF` Horizontal-Chunking Unit Tests Failing (4 tests) | Bug / Regression | High | P1 | **Resolved** | `src/pdf/templates/FullAttendanceSessionPDF.js`, `tests/unit/pdf/full-attendance-export-pdf-render.test.js` |
| **AUD-003** | Unauthenticated Public PDF Endpoint Lacks Zod Validation & Payload/Image Bounds | Security / Performance | High | P1 | **Resolved** | `src/app/api/public/admission/report/pdf/route.js` |
| **AUD-004** | Spoofable `X-Forwarded-Host` `devOtp` Leak in Non-Production Builds | Security | Medium | P1 | **Resolved** | `src/app/api/public/admission/email/send-otp/route.js` |
| **AUD-005** | Faculty `Request Subjects` UI Disabled While Backend API Remains Active | Module / Architecture | Medium | P2 | **Resolved** | `src/app/staff/faculty/academics/page.js`, `src/app/api/staff/faculty/interests/route.js` |
| **AUD-006** | Proxy Review Atomic `UPDATE` Rejects `NULL` `review_status` Rows with `409` | Bug | Medium | P2 | **Resolved** | `src/app/api/staff/faculty/attendance/proxy-reviews/route.js`, `src/components/staff/faculty/ProxyReviewPanel.js` |
| **AUD-007** | Fragmented Documentation in Lowercase `docs/security/` vs `DOCUMENTATION/` | Architecture / Docs | Medium | P2 | **Cross-Linked** | `docs/security/*.md` |
| **AUD-008** | Duplicated Institutional Logo Lookup in `admission-form-docx.js` | Architecture | Low | P3 | **Resolved** | `src/lib/admission-form-docx.js` |
| **AUD-009** | Migration `0040` Pending on Live Production / Staging Databases | Database / Deployment | Medium | P1 | **Open (Deployment Prerequisite)** | `drizzle/0040_proxy_attendance_review.sql`, `src/app/api/student/attendance/verify/route.js` |
| **AUD-010** | Mandatory Report Download Gate Can Block Admission Submission on Download Failure | Component / UX | Medium | P2 | **Accepted / Verified** | `src/app/admission/page.js`, `src/app/api/public/admission/report/pdf/route.js` |
| **AUD-011** | Dynamic `headers()` in `RootLayout` & Unbounded `ArchiveService` `UNION` Counts | Scalability / Performance | Low | P2 | **Accepted / Needs Prod Benchmark** | `src/app/layout.js`, `src/services/archive/ArchiveService.js` |
| **CI-NODE20** | `archive-counts.test.js` Imported `node:sqlite` (Unsupported on CI Node `20.x`) | CI / Test Compatibility | High | P0 | **Resolved** | `tests/unit/archive-counts.test.js` |
| **CI-PW-ADM** | `tests/admission.spec.js` Omitted Mandatory PDF Download Before Confirm & Submit | Test / E2E Regression | High | P0 | **Resolved** | `tests/admission.spec.js`, `src/app/admission/page.js` |

### 4.2 Detailed Evidence & Remediation Specifications

- **AUD-001 (`src/app/public/student/[rollno]/page.js`)**:
  - **Evidence**: Commit `9933fc16` stripped `father_name` and `maskedMobile` from `GET /api/public/student/[rollno]` (`route.js`), but `page.js` (lines 103–109, 157, 229, 279) still queries `studentPersonalDetails.father_name` and `students.mobile` and renders them in public HTML without rate limiting.
  - **Recommended Fix**: Remove `father_name`, `mobile`, and the `studentPersonalDetails` join from `page.js` to match `route.js` zero-trust minimal disclosure.
  - **Regression Test**: Add Vitest/Playwright assertion verifying `father_name` and phone digits do not appear in `/public/student/[rollno]` HTML.
- **AUD-002 (`FullAttendanceExportPDF.js` / `full-attendance-export-pdf-render.test.js`)**:
  - **Evidence**: Commit `2edea590` removed `MAX_SESSIONS_PER_CHUNK` and `S1..Sn` columns from `FullAttendanceExportPDF.js` without updating `tests/unit/pdf/full-attendance-export-pdf-render.test.js`, causing 4 unit test failures in Vitest.
  - **Recommended Fix**: Confirm with product stakeholders whether `S1..Sn` columns are permanently deprecated; if yes, update `full-attendance-export-pdf-render.test.js` and remove unused `sessions`/`sessionStats` parameters cleanly.
- **AUD-003 (`POST /api/public/admission/report/pdf`)**:
  - **Evidence**: Accepts arbitrary JSON without `wrapHandler`/Zod schema; `normalizeDataUriForPdf()` passes `trimmed` JPEG/PNG data URIs verbatim (lines 22–27) and decodes base64 into `sharp()` without byte-length or pixel-dimension caps.
  - **Recommended Fix**: Wrap with Zod schema, enforce max payload/image size (e.g. `<= 1.5 MB` decoded), and validate/re-encode all images with `sharp(..., { limitInputPixels: ... })`.
  - **Regression Test**: Unit test rejecting oversized payloads (`413`/`400`) and malformed `data:image/jpeg;base64,` strings.
- **AUD-004 (`POST /api/public/admission/email/send-otp`)**:
  - **Evidence**: `isLocalhostDev(req)` checks `req.headers.get('host') || req.headers.get('x-forwarded-host')` when `NODE_ENV !== 'production'` and returns `devOtp` in JSON.
  - **Recommended Fix**: Gate `devOtp` strictly on `NODE_ENV === 'development'` AND an explicit local-only flag (never trust `x-forwarded-host` alone).
- **AUD-005 (`src/app/staff/faculty/academics/page.js`)**:
  - **Evidence**: Tab `{ id: 'requests', label: 'Request Subjects', disabled: true }` is disabled in UI only; `POST /api/staff/faculty/interests` remains callable directly.
  - **Recommended Fix**: If subject requests must be disabled institution-wide, enforce a feature flag on `POST /api/staff/faculty/interests` returning `403`/`503`.
- **AUD-006 (`src/app/api/staff/faculty/attendance/proxy-reviews/route.js`)**:
  - **Evidence**: Line 191 and `ProxyReviewPanel.js:98` treat `review_status === null` as pending, but line 243 `UPDATE ... WHERE review_status = 'PENDING'` fails to match `NULL`.
  - **Recommended Fix**: Change line 243 predicate to `or(eq(attendanceSessionLogs.review_status, 'PENDING'), isNull(attendanceSessionLogs.review_status))`.

### 4.3 Prioritized Audit Queue

1. **Critical Issues**: None confirmed in audited scope.
2. **High-Priority Issues (P1)**: `AUD-001`, `AUD-002`, `AUD-003`.
3. **Medium-Priority Issues (P1/P2)**: `AUD-004` (P1), `AUD-009` (P1), `AUD-005` (P2), `AUD-006` (P2), `AUD-007` (P2), `AUD-010` (P2), `AUD-011` (P2).
4. **Low-Priority Issues (P3)**: `AUD-008`.
5. **Tests Required Before Production**: Fix/align `full-attendance-export-pdf-render.test.js` (`AUD-002`), add `POST /api/public/admission/report/pdf` size/malformed-image unit tests (`AUD-003`), add `/public/student/[rollno]` SSR PII-absence test (`AUD-001`), and run migration `0040` + live E2E staging verification (`AUD-009`).

### 4.4 Live Production Server Audit Findings (Dec 14, 2026 Read-Only Inspection)

> Full evidence, timestamps, and verification procedures are recorded in [`session-210-comprehensive-system-audit.md` Section 6](../history/session-210-comprehensive-system-audit.md#6-live-production-server-security-application-log--infrastructure-audit-addendum-december-14-2026).

| ID | Category | Severity | Status | Affected Component |
| :--- | :--- | :--- | :--- | :--- |
| **KUCET-SEC-01** | Security | **Critical** | **Local Script Fixed (Mixed WIP) / Prod Rotation Pending** | `/home/kucet-dev/.bash_history`, `DEPLOYMENT_PACKAGE/SCRIPTS/nightly-backup.sh` (`--defaults-extra-file`, non-`exec` trap) |
| **KUCET-SEC-02** | Security | **High** | **Open (Prod Ops Authorization Required)** | `/var/www/kucet-cms/.env.production` (`0664`), `docker-compose.yml` (`env_file` over-sharing) |
| **KUCET-APP-01** | Application | **High** | **Local Code Fixed & Committed / Pending Prod Deploy** | `EventConfigService.js`, `GET /api/events/config`, `useEventsStatus`, Event UI components (HTTP `503` + `degraded: true`) |
| **KUCET-APP-02** | Application | **High** | **Local Code Fixed & Committed / Pending Prod Deploy** | `src/app/api/student/timetable/route.js`, `src/lib/api-utils.js` (strict safe-int & ambiguous roll_no guards) |
| **KUCET-BKP-01** | Backups | **High** | **Local Script Updated (Mixed WIP) / Prod `rclone.conf` Pending** | `offsite-backup.sh` (`/root/.config/rclone/rclone.conf` missing on prod) |
| **KUCET-SEC-03 / 04** | Security | **Medium / Low** | **Open (Prod Ops Authorization Required)** | `sshd` default password auth policy; `124` pending OS updates; `kucet_cms_test_0024` schema |
| **KUCET-INF-01** | Infrastructure | **Medium** | **Local Compose & Scripts Fixed & Committed / Pending Prod Deploy** | `docker-compose.yml`, `docker-compose.staging.yml`, `health-check.sh`, `staging-health-check.sh`, `nightly-cleanup.sh` (authenticated `SELECT 1`) |
| **KUCET-INF-02** | Infrastructure | **Low** | **Open (Pending Prod Sync)** | Production `/var/www/kucet-cms/DEPLOYMENT_PACKAGE/SCRIPTS/nightly-cleanup.sh` drift |
| **KUCET-AVL-01** | Availability | **Medium** | **Engineering Design Reviewed / Not Yet Deployed** | `deploy.sh` single-replica swap window (`5` historical `502`s) |
| **KUCET-AVL-02** | Availability | **Medium** | **Local Code Fixed & Committed / Pending Prod Deploy** | `public/sw.js` (`v9`), `OfflineClient.js` (`reload()` route preservation, scoped cache cleanup, Playwright verified) |
| **KUCET-SCL-01** | Scalability | **Medium** | **Engineering Design Reviewed / Pending Prod Approval** | Zero Docker CPU/RAM limits & Redis eviction/maxmemory review |
| **KUCET-BKP-02** | Backups | **Medium** | **Local Scripts Fixed (Mixed WIP) / Prod Deploy & Drill Pending** | `nightly-backup.sh` (`kucet_cms` + `kucet_event`), `offsite-backup.sh`, `verify-restore-drill.mjs` |

---

## Cross-References

* [System Debugging Guide](./debugging-guide.md)
* [Common Runtime & Build Errors Catalog](./common-errors.md)
* [Universal Storage Abstraction Architecture](../storage/file-storage.md)
* [Self-Hosted VPS Production Setup](../deployment/vps.md)
