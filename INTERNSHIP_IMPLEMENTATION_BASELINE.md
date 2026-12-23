# KUCET CMS — Internship Management System Implementation Baseline (Phase A)

**Branch:** `testvanilla`  
**HEAD Commit SHA:** `32b89e43dc026b3aeda7f69d2da07ef2fcb20bc5`  
**Working Tree Before Changes:** Clean except `INTERNSHIP_COORDINATOR_SYSTEM_DISCOVERY_REPORT.md`  
**Date:** 2026-12-23  
**Migration Baseline:** `npm run db:check` PASSED (43 migrations, 102 schema tables tracked)

---

## 1. Verified Architecture & Dependencies

### Core Internship Services (`src/services/internships/`)
1. `StudentInternshipService.js` — Applications, internal/external lifecycle, date overlap checks, withdrawal requests & reviews, correction resubmissions, completion verification, **`getApplicationsQueue()`**.
2. `InternshipCompanyService.js` — Normalization, search, listing, creation (application-level duplicate check), verification/rejection, metadata updates.
3. `InternshipOpportunityService.js` — Eligibility engine, student/coordinator listing, creation, updates, status transitions (`DRAFT`, `PUBLISHED`, `UNPUBLISHED`, `CLOSED`, `ARCHIVED`).
4. `InternshipDocumentService.js` — Uploads, document retrieval, deletion, bulk ZIP generation with path sanitization.
5. `InternshipReportingService.js` — 10+ dashboard metrics, analytics breakdowns, 8 institutional reports, CSV & Excel exports.
6. `InternshipNotificationService.js` — Currently writes to `security_notifications` only. Will be extended to also dispatch **Web Push** via the existing `src/services/security/PushNotificationService.js`.

### Existing Web Push & Public API Findings
- **Web Push already exists:** `src/services/security/PushNotificationService.js` uses `web-push` + `push_subscriptions` + `notification_preferences` with VAPID env vars (`VAPID_PUBLIC_KEY` / `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_CONTACT_EMAIL`) and stale `404`/`410` cleanup.
  - **Security improvement needed:** `sendToRecipients()` currently matches `push_subscriptions.user_id` **without** filtering by `user_type` (potential cross-role leakage when student ID equals staff ID).
- **Public company self-registration API:** **Does not exist** under `src/app/api/public/`. Students can currently discover/register external companies through the external internship flow.
- **Realtime:** `Internship*` services do not publish to Redis or Socket.IO; `[REDIS_OFFLINE]` and Socket.IO warnings stem from the global app shell's default `socketio` provider (`src/lib/providers/realtime/factory.js:26`).

### Approved Role & Authorization Policy (Owner-Approved)
- **Designated Internship Coordinator (`faculty` with active `INTERNSHIP` assignment):** Full read/write across all internship modules.
- **Principal (`is_principal` without `INTERNSHIP` assignment):** **Read-only** access to applications, statuses, analytics, and reports. Denied all mutations (`403`).
- **Admin:** Retains existing `/admin/*` institutional policy. Do **not** expand Coordinator UI into an unrestricted Admin interface.
- **All other faculty / staff / students:** Denied Coordinator APIs (`403`).

### Key Confirmed Defects to Repair (Phases B–F)
1. **INT-001 (Critical):** `GET /api/staff/internship/applications` calls missing `getCoordinatorApplicationsQueue({ queueType })` instead of `getApplicationsQueue({ queue })`.
2. **INT-002 (Critical):** `POST /api/staff/internship/opportunities` rejects empty string `""` for optional date fields (`end_date`, `opening_date`); `start_date` must be **required** and `end_date` **optional** (`end_date >= start_date`). Modal lacks required fields.
3. **INT-005 / INT-006 (High):** Dashboard shows simultaneous success & error banners; queue fetch silently swallows non-OK responses.
4. **INT-007 (Medium):** "View Applicants →" link passes query params ignored by dashboard (`useSearchParams` missing).
5. **INT-009 (High):** Auth mismatch between `src/proxy.js` and `src/lib/api-utils.js` for Principal (read-only) and Admin.
6. **INT-010 (Medium):** `PUT /api/staff/internship/companies/[id]` always runs `updateCompany()` after `verifyCompany()` and silently ignores `status: 'PENDING_VERIFICATION'`.
7. **INT-011 (Medium):** `PATCH /api/staff/internship/opportunities/[id]` lacks Zod validation.
8. **INT-012 (Low — Owner-deferred):** Retain application-level `normalized_name` duplicate check; do **not** add a DB `UNIQUE` index in this phase.
9. **INT-013 (High):** Zero API route-handler or UI tests exist for internships.
10. **Cross-role Web Push bug:** `PushNotificationService.sendToRecipients()` ignores `user_type` when querying `push_subscriptions`.

---

## 2. Phase Execution Plan
- **Phase B:** Backend/API contract fixes, Principal read-only auth (`getAuthUser('internship_coordinator_read')` or `{ allowPrincipalReadOnly }`), Zod validation on opportunity `POST`/`PUT`/`PATCH`, company `PUT` fix, duplicate normalization hardening.
- **Phase C:** Business workflow alignment (external vs internal clarity, status transitions, withdrawal/correction/completion verification checks).
- **Phase D:** Split `CoordinatorInternshipDashboardClient.js` into modular components under `src/components/staff/internship/` + dedicated routes (`/applications`, `/opportunities`, `/companies`, `/completions`, `/analytics`) + expandable Sidebar/Navbar navigation + responsive mobile UX + unified notification state.
- **Phase E:** Wire `InternshipNotificationService` to existing `PushNotificationService` (with `user_type` safety) for all key events while keeping DB notifications primary and non-blocking.
- **Phase F:** Verify analytics metrics and export consistency.
- **Phase G:** Add API route, authorization matrix, and workflow integration tests; run targeted tests, full `npm test`, ESLint on changed files, `npm run db:check`, and `npm run build`.
- **Phase H:** Produce final completion report & staging checklist.
