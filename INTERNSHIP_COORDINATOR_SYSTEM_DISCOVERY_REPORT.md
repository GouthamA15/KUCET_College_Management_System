# KUCET Internship Coordinator — Complete System Discovery, Architecture & Workflow Audit

**Repository:** `GouthamA15/KUCET_College_Management_System`  
**Target Branch:** `testvanilla`  
**Environment Under Investigation:** `https://test.kucet.tech`  
**Audit Date:** 2026-12-23  
**Mode:** READ-ONLY DISCOVERY AND INVESTIGATION (No source code, schema, config, or DB mutations were performed)

> **Evidence Distinction Legend**
> - **Verified Repository State:** Directly confirmed by inspecting files and git state in `/run/media/admino/New Volume/User/Desktop/CMS` at commit `32b89e43`.
> - **Verified Test Run:** Confirmed by executing isolated read-only Vitest unit tests (`tests/unit/internships/`).
> - **Observed Runtime Error (User-Reported):** Error logs/screenshots reported from `https://test.kucet.tech` (not independently live-probed in this read-only audit).
> - **Historical Documentation:** Referenced from `GEMINI.md` / `DOCUMENTATION/` (may lag current code).
> - **Unverified Assumption / Hypothesis:** Explicitly flagged wherever deployment env vars, DB rows, or live reverse-proxy config were not accessible.

---

## 1. Repository & Deployment Baseline

| Property | Value | Evidence |
|---|---|---|
| Current branch | `testvanilla` | `git branch -a` |
| HEAD commit SHA | `32b89e43` (`admin fix`) | `git log -1 --oneline` |
| `origin/testvanilla` SHA | `32b89e43` (`admin fix`) | `git log -1 --oneline origin/testvanilla` |
| Local vs remote diff | `0` ahead / `0` behind | `git rev-list --left-right --count HEAD...origin/testvanilla` |
| Working tree | Clean (prior to writing this report) | `git status -s` |
| Recent internship commits | `6d61aecc`, `571654bf` | `git log -n 10 --oneline -- src/services/internships ...` |
| Node.js | `v22.24.0` | `node -v` |
| Next.js | `^16.4.5` (App Router, `standalone`) | `package.json` |
| React | `19.2.4` | `package.json` |
| ORM | `drizzle-orm` `^0.45.1` (`drizzle-kit` `^0.31.10`) | `package.json` |
| Database driver | `mysql2` `^3.16.0` (TiDB Cloud MySQL 8.0) | `package.json`, `GEMINI.md` |
| Validation | `zod` `^4.6.7` | `package.json` |
| Redis | `ioredis` `^5.10.1`, `@upstash/redis` `^1.37.0` | `package.json` |
| Socket.IO | `socket.io` `^4.8.4`, `socket.io-client` `^4.8.4` | `package.json` |
| Queue / Web Push | `@upstash/qstash` `^2.11.1`, `web-push` `^3.6.7` | `package.json` |
| Exports | `exceljs` `^4.4.0`, `xlsx-js-style` `^1.2.0` | `package.json` |
| Logging | `pino` `^10.3.1` | `package.json` |
| Deployment artifacts present | `Dockerfile`, `docker-compose.yml`, `DEPLOYMENT_PACKAGE/{docker-compose.yml,docker-compose.staging.yml,Dockerfile,Dockerfile.realtime,nginx/}` | Directory listing |
| `render.yaml` | **Not present** in repository root | File check (`does not exist`) |

---

## 2. System Architecture

```mermaid
flowchart TD
    subgraph UI["Frontend (Next.js 16 App Router)"]
        SUI["Student Portal<br/>/student/internships/page.js"]
        CUI["Coordinator Console<br/>/staff/internship/dashboard/page.js<br/>CoordinatorInternshipDashboardClient.js"]
        AUI["Admin Institutional Roles<br/>/admin/institutional-roles & /admin/manage-staff"]
    end

    subgraph AUTH["Auth & Routing Layer"]
        PROXY["src/proxy.js<br/>(UI + API gate, silent refresh)"]
        APIUTILS["getAuthUser('internship_coordinator')<br/>src/lib/api-utils.js:471"]
        RBAC["src/lib/rbac.js:51<br/>(Declared, not called by API routes)"]
        CAS["CoordinatorAssignmentService<br/>src/services/identity/CoordinatorAssignmentService.js"]
    end

    subgraph API["API Route Layer"]
        SAPI["/api/student/internships/* (13 routes)"]
        CAPI["/api/staff/internship/* (14 routes)"]
        AAPI["/api/admin/institutional-roles/internship-coordinator"]
    end

    subgraph SVC["Domain Services (src/services/internships/)"]
        SIS["StudentInternshipService"]
        ICS["InternshipCompanyService"]
        IOS["InternshipOpportunityService"]
        IDS["InternshipDocumentService"]
        IRS["InternshipReportingService"]
        INS["InternshipNotificationService<br/>(DB in-app only)"]
    end

    subgraph DB["TiDB MySQL (Drizzle Schema)"]
        T_CO["internship_companies"]
        T_OPP["internship_opportunities"]
        T_SI["student_internships"]
        T_DOC["internship_documents"]
        T_AUD["internship_audit_logs"]
        T_NOTIF["security_notifications"]
        T_FCA["faculty_coordinator_assignments"]
    end

    SUI --> SAPI
    CUI --> CAPI
    AUI --> AAPI
    PROXY --> SUI
    PROXY --> CUI
    SAPI --> SIS & ICS & IOS & IDS
    CAPI --> SIS & ICS & IOS & IDS & IRS & CAS
    CAPI --> APIUTILS --> CAS
    AAPI --> CAS
    SIS --> INS --> T_NOTIF
    SIS --> T_SI & T_AUD
    ICS --> T_CO & T_AUD
    IOS --> T_OPP & T_AUD
    IDS --> T_DOC & T_AUD
    IRS --> T_SI & T_CO & T_OPP
    CAS --> T_FCA

    note1["NOTE: Internship module does NOT<br/>publish to Redis, Socket.IO, Email, or Web Push."]
    SVC -.-> note1
```

---

## 3. Role & Permission Matrix

### How Internship Coordinator Is Identified
- It is **NOT** a standalone login role or separate user table. It is a **dynamic faculty designation** stored in `faculty_coordinator_assignments` with `coordinator_type = 'INTERNSHIP'` and `is_active = true`.
- **Single college-wide invariant:** `CoordinatorAssignmentService.assignCoordinator()` (`src/services/identity/CoordinatorAssignmentService.js:107-159`) automatically revokes any prior active `INTERNSHIP` coordinator (`is_active = false`, `end_date = today`) when a new one is assigned, preserving historical rows and logging `COORDINATOR_REVOKED` + `COORDINATOR_ASSIGNED` to `audit_logs`.
- **Scope:** Institution-wide across all 7 branches (`CSE`, `IT`, `CSD`, `ECE`, `EEE`, `CIVIL`, `MECH`). Branch filtering in queues/reports is query-parameter based, not access-restricted.
- **Eligibility:** Only `ACTIVE` staff accounts with role code `FACULTY` (`src/services/identity/CoordinatorAssignmentService.js:76-105`).
- **RBAC file vs runtime enforcement:** `src/lib/rbac.js:51-57` defines `INTERNSHIP_VIEW`, `INTERNSHIP_MANAGE`, `INTERNSHIP_APPROVE`, `INTERNSHIP_REPORTS` under `internship_coordinator`, but API routes enforce authorization directly via `getAuthUser('internship_coordinator')` (`src/lib/api-utils.js:471-490`), **not** `hasPermission()`.
- **Fail-closed server auth:** All 14 `/api/staff/internship/*` routes call `getAuthUser('internship_coordinator')` and return `403` on failure. Non-coordinator faculty/staff receive `403` even if they call the API directly.
- **Auth mismatch (Proxy vs API):**
  - `src/proxy.js:354` allows `staffPayload.is_principal` to access `/staff/internship` UI pages, **even though** `getAuthUser('internship_coordinator')` in `src/lib/api-utils.js:471-490` does **NOT** grant access to `is_principal` (only `actualRole === 'admin'` or active `INTERNSHIP` assignment).
  - Conversely, `src/proxy.js:299` & `api-utils.js:472` allow `admin` to call `/api/staff/internship/*`, while `src/proxy.js:340` blocks `admin` from opening `/staff/internship/dashboard` UI (requires `staffPayload`).

### Permission Matrix

| Operation | Internship Coordinator (Faculty) | Principal (without assignment) | HOD (without assignment) | Regular Faculty / Staff | Student | Admin |
|---|---|---|---|---|---|---|
| Access `/staff/internship/dashboard` UI | Allowed (`proxy.js:354`) | Allowed by `proxy.js:354`, APIs fail 403 | Redirected (`proxy.js:354`) | Redirected (`proxy.js:354`) | Redirected (`proxy.js:340`) | Blocked (`proxy.js:340` requires `staffPayload`) |
| View applications (`GET .../applications`) | Allowed (`api-utils.js:474`) | **403** (`api-utils.js:479`) | **403** | **403** | Own only via `/api/student/internships` | Allowed (`api-utils.js:472`) |
| Review / approve / reject applications | Allowed | **403** | **403** | **403** | Denied | Allowed |
| Manage & verify companies | Allowed | **403** | **403** | **403** | Search/register via student API | Allowed |
| Create / publish opportunities | Allowed | **403** | **403** | **403** | View eligible only | Allowed |
| Approve / reject withdrawals | Allowed | **403** | **403** | **403** | Request own only | Allowed |
| Verify completions | Allowed | **403** | **403** | **403** | Submit own only | Allowed |
| Export reports / bulk ZIP | Allowed | **403** | **403** | **403** | Denied | Allowed |
| Assign / revoke coordinator role | Denied (`getAuthUser('admin')`) | Denied | Denied | Denied | Denied | Allowed (`/api/admin/institutional-roles/internship-coordinator`) |

---

## 4. Complete Route Map

### Frontend UI Routes
- **Coordinator Console (canonical):** `/staff/internship/dashboard` (`src/app/staff/internship/dashboard/page.js`, client component `CoordinatorInternshipDashboardClient.js`).
- **Student Portal:** `/student/internships` (`src/app/student/internships/page.js`).
- **Admin Role Management:** `/admin/institutional-roles` (links to `/staff/internship/dashboard` at line 432) and `/admin/manage-staff`.
- **Navigation Injection:**
  - `src/components/Navbar.js:85-92` → injects `INTERNSHIP COORDINATION` → `/staff/internship/dashboard` when `staffData?.is_internship_coordinator`.
  - `src/components/Sidebar.js:200-207` → injects `INTERNSHIP COORDINATION` → `/staff/internship/dashboard` when `staffData?.is_internship_coordinator`.
- **Legacy/unrelated routes:** `/api/staff/coordinator/*` belongs to **First Year Coordinator** (APAAR, academic monitoring, student export), **NOT** Internship Coordinator.

---

## 5. API Inventory

### Staff / Coordinator Endpoints (`/api/staff/internship/*`) — All guarded by `getAuthUser('internship_coordinator')`

| Method | Route | Service Call | Validation / Notes |
|---|---|---|---|
| GET | `/api/staff/internship/dashboard` | `InternshipReportingService.getDashboardMetrics()`, `CoordinatorAssignmentService.getActiveInternshipCoordinator()` | Returns `{ metrics, coordinator }`. Works independently of queue endpoint. |
| GET | `/api/staff/internship/applications` | **`StudentInternshipService.getCoordinatorApplicationsQueue(...)`** | **BROKEN (INT-001):** Method does not exist. Actual method is `getApplicationsQueue`. Also passes `queueType` instead of `queue`. |
| GET | `/api/staff/internship/applications/[id]` | `StudentInternshipService.getInternshipById(id, { isCoordinator: true })` | Returns detail + documents. |
| POST | `/api/staff/internship/applications/[id]/review` | `StudentInternshipService.reviewApplication(...)` | Zod: `action` in `APPROVE \| REJECT \| REQUEST_INFO`, optional `remarks`, `instructions`, `is_unverified_company_exception`, `exception_reason`. |
| POST | `/api/staff/internship/applications/[id]/withdrawal` | `StudentInternshipService.handleWithdrawalReview(...)` | Zod: `action` in `APPROVE \| REJECT`, optional `remarks`. |
| POST | `/api/staff/internship/verifications/[id]` | `StudentInternshipService.verifyCompletion(...)` | Zod: `action` in `VERIFY \| REJECT \| REQUEST_DOCS \| REQUEST_CORRECTION`, optional `remarks`. |
| GET | `/api/staff/internship/companies` | `InternshipCompanyService.getCompanies(...)` | Paginated, filterable by `status` & `search`. |
| POST | `/api/staff/internship/companies` | `InternshipCompanyService.createCompany(...)` | Zod allows `""` via `.or(z.literal(''))` for `website` and `contact_email`. `auto_verify` defaults to `true`. |
| GET | `/api/staff/internship/companies/[id]` | `InternshipCompanyService.getCompanyById(id)` | Returns company row. |
| PUT | `/api/staff/internship/companies/[id]` | `verifyCompany(...)` + `updateCompany(...)` | **Bug:** Always calls `updateCompany()` after `verifyCompany()`; silently ignores `status: 'PENDING_VERIFICATION'`. |
| GET | `/api/staff/internship/opportunities` | `InternshipOpportunityService.getOpportunities(...)` | Paginated, filterable. |
| POST | `/api/staff/internship/opportunities` | `InternshipOpportunityService.createOpportunity(...)` | **BROKEN (INT-002):** `start_date`, `end_date`, `opening_date` regex rejects `""` sent by `oppForm`. |
| GET | `/api/staff/internship/opportunities/[id]` | `InternshipOpportunityService.getOpportunityById(id)` | Returns single opportunity. |
| PUT | `/api/staff/internship/opportunities/[id]` | `InternshipOpportunityService.updateOpportunity(...)` | Zod: same strict date regex (no `""` handling). |
| PATCH | `/api/staff/internship/opportunities/[id]` | `InternshipOpportunityService.setOpportunityStatus(...)` | **Weak validation:** No Zod schema; passes `body.status` straight to service. |
| GET | `/api/staff/internship/reports` | `getReportData(...)` or `getAnalytics(...)` | Supports 8 report types when `reportType` param is provided. |
| GET | `/api/staff/internship/reports/export` | `generateReportCsv(...)` or `exportInternshipExcel(...)` | Synchronous CSV/XLSX download (`Cache-Control: no-store`). |
| GET / POST | `/api/staff/internship/bulk-download` | `InternshipDocumentService.generateBulkDocumentZip(...)` | Synchronous ZIP export with sanitized path hierarchy. |
| GET | `/api/staff/internship/audit` | Direct Drizzle query on `internship_audit_logs` | Paginated, filterable by `action`. |

### Student Endpoints (`/api/student/internships/*`) — 13 Routes Identified
`route.js`, `[id]/route.js`, `[id]/completion/route.js`, `[id]/documents/route.js`, `[id]/documents/[docId]/route.js`, `[id]/resubmit/route.js`, `[id]/withdraw/route.js`, `check-overlap/route.js`, `companies/route.js`, `documents/route.js`, `external/route.js`, `opportunities/route.js`, `opportunities/[id]/apply/route.js`.

---

## 6. Service & Database Architecture

### Internship Services (`src/services/internships/`)
1. `StudentInternshipService.js` — `computeCanonicalStatus()`, `checkInternshipDateOverlaps()`, `getStudentInternships()`, `getInternshipById()`, `applyToOpportunity()`, `applyForOpportunity()`, `registerExternalInternship()`, `submitCompletion()`, `resubmitAdditionalInfo()`, `requestWithdrawal()`, `handleWithdrawalReview()`, `reviewApplication()`, `verifyCompletion()`, **`getApplicationsQueue()`** (line 1142).
2. `InternshipCompanyService.js` — `normalizeName()`, `searchCompanies()`, `getCompanies()`, `getCompanyById()`, `createCompany()`, `verifyCompany()`, `updateCompany()`.
3. `InternshipOpportunityService.js` — `evaluateEligibility()`, `getStudentOpportunities()`, `getOpportunities()`, `getOpportunityById()`, `createOpportunity()`, `updateOpportunity()`, `setOpportunityStatus()`.
4. `InternshipDocumentService.js` — `sanitizePathSegment()`, `readFileBufferFromKey()`, `uploadDocument()`, `getDocuments()`, `deleteDocument()`, `getStudentDocuments()`, `generateBulkDocumentZip()`.
5. `InternshipReportingService.js` — `sqlStudentBranch`, `sqlAcademicYear`, `getDashboardMetrics()`, `getAnalytics()`, `getReportData()`, `generateReportCsv()`, `exportInternshipExcel()`.
6. `InternshipNotificationService.js` — `notifyStudent()`, `notifyCoordinator()` (writes to `security_notifications` only).

### Database Entity Relationship Diagram (`src/db/schema/internships.js`, migrations `0033` & `0034`)

```mermaid
erDiagram
    students ||--o{ student_internships : "has"
    staff_accounts ||--o{ internship_companies : "verifies"
    staff_accounts ||--o{ internship_opportunities : "creates"
    staff_accounts ||--o{ student_internships : "reviews / verifies"
    internship_companies ||--o{ internship_opportunities : "posts"
    internship_companies ||--o{ student_internships : "hosts"
    internship_opportunities ||--o{ student_internships : "receives"
    student_internships ||--o{ internship_documents : "attaches"
    student_internships ||--o{ internship_audit_logs : "logs"
    internship_opportunities ||--o{ internship_audit_logs : "logs"
    internship_companies ||--o{ internship_audit_logs : "logs"
```

- **Unique constraints:** `uq_student_internal_opp` on `(student_id, opportunity_id)` prevents duplicate internal applications.
- **Company deduplication:** `normalized_name` index (`idx_ic_norm_name`) checked in `InternshipCompanyService.createCompany()`; note there is **no DB `UNIQUE` constraint** on `normalized_name`, so concurrent inserts can create duplicates.
- **Single-table lifecycle:** Both `INTERNAL_APPLICATION` and `EXTERNAL_SELF_IDENTIFIED` live in `student_internships` with three status enums: `application_status`, `internship_status`, `completion_status` (plus `stage`).
- **Soft-delete:** None on core internship tables (`is_active` exists on `internship_companies`; opportunities use `ARCHIVED`).

---

## 7. Known Error Investigations (Confirmed Root Causes)

### INT-001: HTTP 500 — `StudentInternshipService.getCoordinatorApplicationsQueue is not a function`
- **Status:** **CONFIRMED**
- **Affected Route:** `src/app/api/staff/internship/applications/route.js:21-29`
- **Root Cause:** The route calls `StudentInternshipService.getCoordinatorApplicationsQueue({ page, limit, queueType, ... })`, but `StudentInternshipService` (`src/services/internships/StudentInternshipService.js:1142`) defines **`getApplicationsQueue({ queue, branch, academicYear, companyId, status, search, page, limit })`**. Both the **method name** and the **queue parameter key** (`queueType` vs `queue`) mismatch!
- **Secondary Impact:** In `CoordinatorInternshipDashboardClient.js:133-139`, `fetchApplicationsQueue` only handles `if (res.ok)` and silently ignores 500 responses, leaving the table displaying *"No applications found in this queue."*

### INT-002: HTTP 400 — `POST /api/staff/internship/opportunities`
- **Status:** **CONFIRMED**
- **Affected Files:**
  - Frontend state: `src/app/staff/internship/dashboard/CoordinatorInternshipDashboardClient.js:69-89`
  - Backend schema: `src/app/api/staff/internship/opportunities/route.js:16-17,23`
- **Root Cause:** `oppForm` initializes `start_date: ''`, `end_date: ''`, and `min_cgpa: ''`. The Create Opportunity modal provides **no input fields** for `start_date` or `end_date` (nor `opening_date`, `eligible_branches`, `eligible_academic_years`, `duration`, `location`, `required_skills`, `required_qualifications`, or `additional_requirements`). The backend Zod schema `z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable()` **rejects empty string `""`**. By contrast, `CreateCompanySchema` uses `.or(z.literal(''))` for optional URL/email fields.
- **Secondary Issue:** `min_cgpa: ''` is coerced to `0` by `z.coerce.number()`. And when validation fails, the frontend displays only `json.error` (`"Validation Error"`), discarding the field-level error details returned by `parsed.error.format()`.

### INT-003 & INT-004: Socket.IO WebSocket Errors & `[REDIS_OFFLINE]`
- **Status:** **CONFIRMED (Source) / UNVERIFIED (Render Env)**
- **Affected Files:**
  - `src/lib/providers/realtime/factory.js:26,51` — defaults `REALTIME_PROVIDER` to `'socketio'` and `REDIS_URL` to `'redis://127.0.0.1:6379'`.
  - `src/lib/providers/realtime/RedisRealtimeProvider.js:42` — logs `[REDIS_OFFLINE]`.
  - `src/lib/realtime/client.js:313` — logs `[Realtime] Socket connection error`.
- **Impact on Internship Module:** **None functionally.** The internship services and dashboard do **not** publish to or subscribe from Redis or Socket.IO; all notifications go to `security_notifications` in MySQL. These warnings originate from the shared app shell.

### INT-005: Simultaneous Success & Validation Error Banners on Dashboard
- **Status:** **CONFIRMED**
- **Affected File:** `src/app/staff/internship/dashboard/CoordinatorInternshipDashboardClient.js:393,425,540-552`
- **Root Cause:** `handleCreateCompanySubmit` sets `statusMessage` (`'Company registered and verified!'`). When `handleCreateOppSubmit` subsequently runs, it clears `errorMessage` (`setErrorMessage(null)`) but **never clears `statusMessage`**, so both banners render simultaneously.

### INT-006: Zero Application Records Despite 1 Verified Company
- **Status:** **CONFIRMED (Explained by Independent Endpoints + INT-001)**
- `GET /api/staff/internship/dashboard` succeeds independently and returns live counts from `InternshipReportingService.getDashboardMetrics()`.
- `metrics.verified_companies` queries `internship_companies` directly (`1` verified company), while `metrics.total_internships` queries `student_internships` (`0` if no rows exist).
- Meanwhile, the Review Queues table always fails silently with `500` due to **INT-001**, so even if rows were added to `student_internships`, the queue table would still appear empty.

### INT-007 & INT-008: Navigation / URL & UI/UX Findings
- **Dead query-string link:** `CoordinatorInternshipDashboardClient.js:941` links to `/staff/internship/dashboard?queue=INTERNAL_APPLICATIONS&search=...`, but the component **never reads `useSearchParams()`** — clicking it does not switch tabs or apply filters.
- **Incomplete modal forms:** Create Opportunity modal omits inputs for branches, academic years, start/end dates, duration, location, skills, qualifications, and draft/publish choice.
- **Monolithic client component:** `CoordinatorInternshipDashboardClient.js` is **1,942 lines** with 4 tabs, 5 modals, and inline tables.
- **Responsive/mobile concerns:** Multiple modals use fixed multi-column grids (`grid-cols-2`, `grid-cols-3`) without `sm:` stacking breakpoints (e.g., lines 1690, 1720, 1765, 1806).

---

## 8. Test Coverage & Safe Execution Results

Executed command (isolated, non-mutating unit tests):
```bash
npx vitest run tests/unit/internships/ --reporter=verbose
```
- **Result:** `5 passed (5)` test files, `29 passed (29)` tests (6.65s).
- **Covered:** Eligibility engine, roll number derivation, `applyToOpportunity` alias check, `computeCanonicalStatus` (11 statuses), CSV escaping & 8 report types existence, ZIP path sanitization, company name normalization.
- **Major Coverage Gaps (0 tests):**
  - No unit/integration tests for **any** `/api/staff/internship/*` or `/api/student/internships/*` route handler (this is why **INT-001** and **INT-002** escaped CI).
  - No tests for `CoordinatorInternshipDashboardClient.js`.
  - No permission/authorization tests verifying `403` for non-coordinator faculty or Principal.
  - No DB integration tests for duplicate company race conditions or state transitions.

---

## 9. Consolidated Issue Register

| ID | Issue | Severity | Confidence | Status |
|---|---|---|---|---|
| INT-001 | `GET /api/staff/internship/applications` calls missing `getCoordinatorApplicationsQueue` (and wrong arg `queueType`) | **Critical** | Confirmed | Root cause proven |
| INT-002 | `POST /api/staff/internship/opportunities` fails 400 (`start_date`/`end_date` `""` rejected by Zod regex; missing modal inputs) | **Critical** | Confirmed | Root cause proven |
| INT-003 | Socket.IO connection errors in client console (shared app shell, unrelated to internship APIs) | Medium | Confirmed | Env/proxy config unverified |
| INT-004 | `[REDIS_OFFLINE]` defaulting to `127.0.0.1:6379` (shared app shell, unrelated to internship APIs) | Medium | Confirmed | Render `REDIS_URL` unverified |
| INT-005 | Simultaneous green success + red validation error banners (`statusMessage` not cleared on new submit) | Low | Confirmed | Root cause proven |
| INT-006 | Queue table silently swallows 500s (`if (res.ok)`) and shows empty state | High | Confirmed | Root cause proven |
| INT-007 | "View Applicants →" query params ignored; `useSearchParams` not used | Medium | Confirmed | Root cause proven |
| INT-008 | Missing responsive breakpoints (`grid-cols-2`/`grid-cols-3`) in modals; 1,942-line monolith | Medium | Confirmed | Code-verified |
| INT-009 | Auth mismatch: `proxy.js` allows `is_principal` on UI while API returns 403; `admin` allowed on API while blocked on UI | High | Confirmed | Root cause proven |
| INT-010 | `PUT /api/staff/internship/companies/[id]` always runs `updateCompany()` and ignores `PENDING_VERIFICATION` | Medium | Confirmed | Root cause proven |
| INT-011 | `PATCH /api/staff/internship/opportunities/[id]` has no Zod validation | Medium | Confirmed | Root cause proven |
| INT-012 | `internship_companies.normalized_name` has non-unique index (race condition risk for duplicates) | Low | Confirmed | Schema-verified |
| INT-013 | Zero API-route test coverage for internship module | High | Confirmed | Test run verified |
