# Proxy-Free Attendance System Documentation

## 1. Overview & Security Philosophy

The **KUCET Proxy-Free Attendance System** eliminates traditional roll-call proxy attendance through multi-factor cryptographic and physical verification. It enforces spatial geofencing, temporal dynamic PINs, encrypted QR token scanning, hardware device fingerprinting, and IP address logging.

Faculty members start live attendance sessions from their mobile or desktop devices. Students within a 50-meter campus geofence scan a dynamic QR code or submit a 4-digit PIN while their device fingerprint and location are verified in real time.

```mermaid
flowchart TD
    A[Faculty Starts Attendance Session] --> B[Capture Geolocation Lat/Long & Set Expiry]
    B --> C[Generate Dynamic 4-Digit PIN & 64-Char Session Token]
    C --> D[Display Live QR Code / PIN on Screen]
    
    E[Student Scans QR Code / Enters PIN] --> F[Client Collects GPS Coords + Device Hash + IP]
    F --> G[POST /api/student/attendance/verify]
    
    G --> H{1. Session Active & Not Expired?}
    H -->|No| I[Reject: 403 Session Closed or Expired]
    H -->|Yes| J{2. Branch & Semester Eligible?}
    
    J -->|No| K[Reject: 403 Branch/Semester Mismatch]
    J -->|Yes| L{3. Distance <= 50m & Accuracy <= 100m?}
    
    L -->|No| M[Reject: 403/400 Out of Geofence Bounds]
    L -->|Yes| N{4. PIN Matches & Attempts < 3?}
    
    N -->|No| O[Record FAILED_PIN / LOCKED & Reject 403]
    N -->|Yes| P{5. Device Fingerprint Unique?}
    
    P -->|Multi-Student Same Device| Q[SUSPICIOUS_PROXY: Preserve Original Student & Queue Faculty Review]
    P -->|Unique Device| R[Atomic Commit: Log SUCCESS + studentAttendance PRESENT]
    
    R --> S[(student_attendance & attendance_session_logs)]
    S --> T[Realtime SSE Broadcast: STUDENT_VERIFIED]
```

### Supported Attendance Recording Modes

The faculty interface exposes **3 active attendance modes** and 1 read-only historical view in `AttendanceModeSelector.js`:
1. **Manual Entry (`mode = 'manual'`)**: Traditional roster view allowing individual student status toggles (`PRESENT`, `ABSENT`, `NCC`, `MEDICAL`) and bulk actions ("Confirm All", "Follow Previous Session").
2. **GPS & PIN Based (`mode = 'gps'`)**: Faculty starts a geofenced session (`POST /api/staff/faculty/attendance/session`), capturing faculty GPS coordinates and displaying a dynamic 4-digit PIN. Students within 50m submit the PIN on their portal.
3. **Zero Trust Attendance (`mode = 'qr'`)**: Continuous QR scanning engine where faculty device or student camera validates dynamic session tokens.
4. **Attendance History (`mode = 'view'`)**: Read-only timeline view of past conducted sessions, syllabus topics covered, and attendance percentages.

---

## 2. 50m GPS Geofence Verification Engine

To ensure students are physically present inside the designated lecture hall or lab, the system computes the spatial distance between the faculty member's device location and the student's submission location using the **Haversine Distance Formula**.

### Spatial Distance Calculation Algorithm

```javascript
/**
 * Computes surface distance between two WGS84 coordinates in meters
 */
function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000; // Earth's radius in meters
  const dLat = (lat2 - lat1) * (Math.PI / 180);
  const dLon = (lon2 - lon1) * (Math.PI / 180);
  
  const a = 
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * (Math.PI / 180)) * Math.cos(lat2 * (Math.PI / 180)) * 
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
    
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}
```

### Geofence Enforcement Parameters

| Parameter | Operational Value | Verification Rule |
| :--- | :--- | :--- |
| **Max Radius Boundary** | `50.0 Meters` | Submissions where `distance > 50.0m` are rejected (`FAILED_LOCATION`). |
| **GPS Accuracy Threshold** | `<= 25.0 Meters` | If device reports accuracy `> 25m`, student is prompted to enable High Accuracy Location Services. |
| **Database Precision** | `decimal(10, 8)` / `decimal(11, 8)` | High precision latitude/longitude storage in `attendance_sessions`. |

---

## 3. Dynamic 4-Digit PINs & Tokenized Session Lifecycle

Attendance sessions are short-lived to prevent remote code sharing via messaging apps.

```mermaid
stateDiagram-v2
    [*] --> Active : Faculty Launches Session
    
    state Active {
        [*] --> DisplayPIN : Generate Random 4-Digit PIN e.g., 4829
        DisplayPIN --> DisplayQR : Encode 64-Char Token into QR
    }
    
    Active --> Expired : Session Timeouts (5-10 Mins)
    Active --> Closed : Faculty Clicks Stop Attendance
    Closed --> TopicLogged : Faculty Logs Lecture Topic
    TopicLogged --> [*]
```

### Session Lifecycle Rules
1. **Dynamic Generation**: When faculty clicks "Start Session", the backend generates a random 4-digit PIN (`session_pin`) and a cryptographically secure 64-character token (`session_token`).
2. **Short TTL Expiry**: Sessions auto-expire after a configured window (typically 5 to 10 minutes).
3. **Session Re-keying**: Faculty can refresh the PIN at any time during an active lecture to invalidate previously shared PINs.
4. **Session Termination Authorization (`DELETE /api/staff/faculty/attendance/session`)**: Active sessions can be terminated by the primary assigned faculty, the session creator (such as a designated substitute for the day), the Head of Department (HOD) for that branch, or a Super Admin. Unauthorized termination attempts are rejected with 403 Forbidden.

---

## 4. Alphanumeric QR Code Scanning (`QRScannerPanel.js`)

The front-end scanner component (`src/components/staff/faculty/QRScannerPanel.js`) provides an interactive camera interface for scanning dynamic session QR codes.

### Key Technical Characteristics
- **Dynamic Encoding**: The QR code encodes a high-entropy session URL:  
  `https://cms.kucet.ac.in/student/attendance/scan?token=e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`
- **Auto Camera Selection**: Uses WebRTC `getUserMedia()` prioritizing environment/rear facing cameras on mobile browsers.
- **Client-Side Decoding**: Processes frames using `jsQR` canvas analysis to extract session tokens instantly.

---

## 5. Device & Network Fingerprinting (`attendance_session_logs`)

To prevent a single student from logging in on multiple phones or submitting attendance for absent peers, every submission creates a audit record in `attendance_session_logs`.

```javascript
// Source: src/db/schema/attendance.js
export const attendanceSessionLogs = mysqlTable('attendance_session_logs', {
  id: int('id').autoincrement().primaryKey().notNull(),
  session_id: int('session_id').notNull(),
  student_id: int('student_id').notNull(),
  device_hash: varchar('device_hash', { length: 255 }),
  ip_address: varchar('ip_address', { length: 45 }),
  ua_hash: varchar('ua_hash', { length: 32 }),
  status: mysqlEnum('status', ['SUCCESS', 'FAILED_LOCATION', 'FAILED_EXPIRED', 'FAILED_PIN', 'LOCKED']),
  created_at: timestamp('created_at').defaultNow(),
}, (table) => ({
  sessionIpUaIdx: index('idx_session_ip_ua').on(table.session_id, table.ip_address, table.ua_hash),
  studentSessionIdx: index('idx_asl_student_session').on(table.student_id, table.session_id),
}));
```

### Fraud Prevention Rules
- **Hardware Device Lock (`device_hash`)**: Browser storage UUID and device fingerprinting produce a unique client `device_hash`. A single physical device cannot mark attendance for more than one student per lecture session (`finalDeviceId` check). Attempts from the same device for multiple student roll numbers are strictly locked out with both records marked `ABSENT`.
- **Campus Wi-Fi NAT & Network Telemetry**: In university classrooms, all students connect to the department access point sharing a single egress NAT IP and common mobile browser user-agents. While `ip_address` and `ua_hash` are logged for forensic audit telemetry (`[ATTENDANCE_NETWORK_TELEMETRY]`), they do not trigger false-positive proxy penalties across different physical devices.

---

## 6. Lecture Topic Tracking (`LectureTopicModal.js` & Inline Panels)

To comply with NBA/NAAC syllabus coverage audits, faculty members must log the curriculum topics covered during each session.

### Dual Entry Workflows
1. **Inline Quick-Save Panel**: Both desktop (`AttendanceSheet.js`) and mobile (`MobileAttendanceSheet.js`) feature an inline "Topic Completed / Lecture Notes" panel. Faculty can type topics directly into the sheet at any time and click **"Save Topic"** (`PATCH /api/staff/faculty/attendance/session/topic`) or save atomically alongside attendance marks (`POST /api/staff/faculty/attendance`).
2. **Post-Session Modal**: When faculty clicks **"Stop Session"**, `LectureTopicModal.js` appears as a confirmation dialog to verify or enter topic descriptions before concluding.
3. **Session Query Integration**: Whenever a past date or session number is selected on the attendance roster, `GET /api/staff/faculty/attendance/status` automatically queries `attendance_sessions` and populates the recorded topic.

---

## 7. Deterministic Roster State Management & React 19 Stability

The faculty live monitoring UI utilizes deterministic React state management in `FacultyAttendanceContext.js` to ensure zero rendering collisions and instant optimistic-feeling responsiveness across GPS, QR, and Manual entry modes.

### Stability & Concurrency Guardrails
- **Pure State Updaters**: State setters (`attendanceStatusMap`, `absentCountMap`) avoid nesting `startTransition` or secondary dispatchers inside state updater functions, preventing React Error #479 (`dispatchOptimisticSetState` / nested transition collision).
- **Batch Updates**: `setBatchAttendanceStatus()` enables bulk updates (e.g., "Confirm All", "Follow Previous Session") in a single render pass.
- **Proxy Token Header Forwarding**: Edge proxy (`src/proxy.js`) forwards refreshed JWT tokens via `x-staff-auth` request headers, ensuring immediate authentication without downstream 401 drops.
- **Role & Substitution Hierarchy**: Attendance status queries, assignment lookups, and topic logging support primary faculty, assigned substitute faculty (`faculty_substitutions`), department HODs, and Super Admins.

---

## 8. Hardened Student PIN & GPS Verification Workflow

In `POST /api/student/attendance/verify`, student attendance submission via 4-digit PIN or dynamic QR token is hardened with multi-layer verification and atomic persistence.

### Verification Lifecycle
1. **Granular Session State Inspection**:
   - HTTP 404: Session does not exist.
   - HTTP 403: Session is inactive (`is_active = 0`) with explicit message *"This attendance session has ended or is closed"*.
   - HTTP 403: Session has expired (`expires_at <= now`) with explicit message *"This attendance session has expired"*.
2. **Student Department & Semester Eligibility**:
   - The student's department code (derived from institutional roll number or registry record) must strictly match the assigned course branch. Cross-department PIN submission is rejected with HTTP 403.
   - The student's current academic semester (computed via `calculateYearAndSemesterAsync`) is verified against the course semester.
3. **Multi-Check Duplicate Prevention**:
   - Prevents duplicate requests by inspecting both `attendanceSessionLogs` (returns HTTP 409 if status is already `SUCCESS`) and `studentAttendance` (returns HTTP 409 if status is already `PRESENT`).
4. **Immediate Atomic Attendance Commitment**:
   - Verified student submissions are committed in an atomic `db.transaction()` that simultaneously inserts the audit record into `attendanceSessionLogs` AND upserts the student's status as `PRESENT` in `studentAttendance` using the canonical assignment ID. This guarantees students are marked present immediately without relying on manual faculty panel re-saves.

---

## 9. Attendance Troubleshooting & Failure Recovery Protocol

When attendance marking or session verification fails in the classroom, follow this verified troubleshooting procedure:

### Common Failure Modes & Diagnostics

1. **`[AttendanceSaveRollback]` ("Please set attendance status for all students")**:
   - **Cause**: One or more students in the active roster have not been toggled (their status remains `null`).
   - **Resolution**: Use "Confirm All" to mark all unflagged students as Present or check the bottom of the roster for unassigned rows before clicking Save.
2. **"Semester has ended. Attendance locked." (HTTP 403)**:
   - **Cause**: `isSemesterActive` in `src/lib/academic-utils.js` returned false because the semester end date has passed or college info session is inactive.
   - **Resolution**: HOD or Admin must extend semester instructional days in the academic calendar.
3. **"3 failed PIN attempts. You are now locked out of this session." (HTTP 403)**:
   - **Cause**: Student entered an incorrect 4-digit PIN 3 consecutive times. Status is recorded as `LOCKED` in `attendanceSessionLogs`.
   - **Resolution**: Faculty must mark the student manually via the Manual Entry mode grid.
4. **"You are not within the allowed radius (50m) of the classroom." (HTTP 403)**:
   - **Cause**: Haversine distance between faculty session coordinates and student device exceeds 50 meters, or device reported accuracy `> 100m`.
   - **Resolution**: Student must enable High Accuracy Location / Wi-Fi scanning in device settings.
5. **Realtime Socket / SSE Disconnect**:
   - **Cause**: Standalone Node socket server (`:4000`) or Redis pub/sub is unreachable.
   - **Resolution**: Note that realtime disconnection **does NOT prevent attendance saving**. Faculty can continue marking attendance; data is saved directly over HTTP REST (`POST /api/staff/faculty/attendance`).

---

## 10. Attendance Correction Disputes Workflow (Migration `0022`)

To resolve legitimate student attendance grievances (e.g., official institutional duty, medical leaves, NCC camps, or technical geofence failures):

```mermaid
flowchart TD
    Student[Student in Portal /student/academics] -->|File Correction Request| Form[Dispute Form: Date, Session, Requested Status, Reason]
    Form -->|Upload Proof Document| Storage[Private Storage: kucet/disputes/uuid.ext]
    Storage -->|Insert Record| DB[(student_attendance_disputes table\nStatus: PENDING)]
    
    DB --> Reviewer[Faculty / HOD Classroom Console /staff/faculty/academics]
    Reviewer -->|Inspect Evidence in Proof Viewer| Decision{Review Decision}
    Decision -->|Reject with Feedback| Rejected[Status: REJECTED\nReviewer Notes Persisted]
    Decision -->|Approve Dispute| Approved[Status: APPROVED\nstudentAttendance Marked PRESENT/NCC/MEDICAL\nWrite to attendance_audit_logs]
```

### Key Security & Operational Invariants
1. **Evidence Upload IDOR Defense**: The proof viewer endpoint (`/api/assets/view/...`) authoritatively checks that the requester is either the owning student, the assigned faculty, or the department HOD. Students cannot view or tamper with other students' dispute evidence.
2. **Atomic Correction & Audit Trail**: When a dispute is marked `APPROVED`, the student's corresponding record in `student_attendance` is updated to the approved status (`PRESENT`, `NCC`, or `MEDICAL`) within a database transaction. Simultaneously, a row is inserted into `attendance_audit_logs` capturing `previous_status`, `new_status`, `modified_by_staff_id`, `change_type: 'DISPUTE_APPROVAL'`, and reason.
3. **Institutional Attendance Credit Policy**: Kakatiya University policy awards attendance credit for `PRESENT`, `NCC` (National Cadet Corps / official duty), and `MEDICAL` statuses. All attendance calculations across the system compute attended classes as:
   $$\text{Total Attended} = \text{Present Count} + \text{NCC Count} + \text{Medical Count}$$
4. **Reviewer Audit Trail**: Rejections, requests for additional information (`MORE_INFO_REQUIRED`), and approvals mandate reviewer comments and store `reviewed_by_staff_id` and `reviewed_at` timestamps.

---

## 11. Academic Calendar & Instructional Scheduling Engine

The academic calendar subsystem (`src/app/staff/academic-calendar/`) establishes institutional dates and attendance boundaries:
1. **Day Classification**: Classifies each calendar date into:
   - `WORKING`: Standard instructional day. Attendance sessions permitted.
   - `HOLIDAY`: Declared public or university holiday. Attendance blocked unless explicit HOD exception is granted.
   - `EXAM`: Semester or internal examination period.
   - `INTERNAL`: Continuous internal assessment days.
   - `EVENT`: College festivals, technical symposiums, sports championships, or orientation programs.
2. **Automated Batch Setup**: HODs and Super Admins can auto-populate a semester's calendar by specifying start date, end date, and weekend policies (Sunday, alternate Saturdays).
3. **Session Boundary Invariant**: Faculty members cannot initiate attendance sessions on dates outside active semester bounds or on declared holidays without HOD authorization.

---

## 12. Lab Batch Management & Scheduling Engine (Migration `0031`)

Practical laboratory subjects often divide a classroom cohort into smaller sub-groups (e.g. Batch 1 and Batch 2) to match laboratory workbench capacity:

### Database Models (`src/db/schema/operations.js`)
- **`lab_batch_allocations`**: Defines cohort allocations for a subject (`academic_year`, `branch`, `semester`, `subject_code`, `batch_1_name`, `batch_2_name`, `version`, `status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'`).
- **`lab_batch_students`**: Links individual students to specific batches (`allocation_id`, `student_id`, `batch_number: 1 | 2`).
- **`lab_batch_allocation_audit_logs`**: Tracks complete allocation version history, modifications, publishing timestamps, and administrative change reasons.

### Operational Attendance Invariants
1. **Batch-Scoped Sessions**: When starting attendance for a practical subject, the faculty specifies `batch_number` (`0` for entire cohort, `1` for Batch 1, `2` for Batch 2).
2. **PIN & GPS Isolation**: Students allocated to Batch 2 cannot verify into an active Batch 1 attendance session, and vice-versa.
3. **Attendance Denominator Accuracy**: In student academic summaries, practical laboratory attendance denominators accurately count only sessions held for that student's assigned lab batch (or whole-cohort sessions), preventing false absence penalties for periods held for the other batch.

---

## 13. Reuse Previous Session Attendance Workflow

For faculty teaching consecutive back-to-back periods (e.g. Periods 3 & 4 or 3-hour practical labs):
- Faculty can open the **Reuse Previous Session Attendance** modal (`ReuseAttendanceModal.js`, commit `d55e0d96`).
- The system automatically loads the attendance roster marked in the immediate predecessor session.
- Faculty can review the populated roster, apply individual status adjustments if any student arrived late or departed early, and commit the new session with a single confirmation.
- Eliminates redundant manual marking while preserving individual session integrity and audit logs.

---

## 14. 90-Day Student Inactivity & Multi-Stage Reactivation

To maintain regulatory compliance and prevent phantom student rosters:
1. **Automated Inactivity Detection**: Tracks students with 90+ consecutive days without qualifying attendance (`PRESENT`, `NCC`, or `MEDICAL`).
2. **Account Deactivation**: Transitions `students.student_status` from `ACTIVE` to `INACTIVE_ATTENDANCE` and writes to `student_inactivity_logs`.
3. **Two-Stage Reactivation Workflow (`student_reactivation_requests`)**:
   - Inactive student logs in and is redirected to `/student/reactivate` to submit a formal reactivation request with reason.
   - **Stage 1 (HOD Review)**: Department HOD reviews attendance history and recommends approval or rejection with remarks.
   - **Stage 2 (Admin Review)**: Super Admin / Principal grants final approval, restoring `student_status` to `ACTIVE`.

---

## 15. Comprehensive Attendance Register PDF & CSV Export

The attendance export engine provides two distinct A4 portrait PDF formats on `/staff/faculty/attendance/[assignmentId]/history` via [`AttendanceHistoryViewer.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/components/staff/faculty/AttendanceHistoryViewer.js) and `GET /api/staff/faculty/attendance/export/pdf`:
- **Overall Attendance (`format=overall`, default — [`FullAttendanceExportPDF.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/pdf/templates/FullAttendanceExportPDF.js))**: Unified A4 portrait summary register (`S.No`, `Roll No`, `Student Name`, `Conducted`, `Present`, `Absent`, `Attendance %` across the 551.28pt printable width). Keeps the trailing 2 student rows grouped with `summaryTotalsRow` and `signaturesBlock` inside `<View wrap={false}>` to prevent orphaned signature blocks. Downloads as `overall_attendance_<SUBJECT>_<BRANCH>_Sem<N>.pdf`.
- **Full Attendance (`format=full` — [`FullAttendanceSessionPDF.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/pdf/templates/FullAttendanceSessionPDF.js))**: Restored session-wise attendance register displaying horizontal session columns (`S1, S2, ... Sn`) chunked into batches of `MAX_SESSIONS_PER_CHUNK = 10` per A4 page (`Part X of Y`), preserving per-session attendance marks (`P`/`A`/`N`/`M`) and session totals. Downloads as `full_attendance_<SUBJECT>_<BRANCH>_Sem<N>.pdf`.
- **Mobile & Desktop Download Handling**: Both buttons use `handleDownloadPdf(format)` with per-format loading state (`downloadingFormat`), duplicate-click prevention, Blob Object URL download on desktop/Android, and `window.open(..., '_blank')` fallback on iOS Safari.
- **Single Session Register PDF (`AttendanceSessionPDF.js`)**: Generates an authoritative signed single-session roster with topics covered, session number, time, GPS coordinates, and breakdown counts (`Present`, `NCC`, `Medical`, `Absent`).
- **CSV Data Streaming**: Streams raw session and aggregated subject attendance data formatted for university submission.

---

## 16. Shared-Device Collision & Proxy Review Workflow (Phase II, Migration `0040`)

*(Added in commits `9933fc16`, `d2742e26` — November 29, 2026)*

Previously, a multi-student device/IP+UA collision during `POST /api/student/attendance/verify` marked **both** the original verified student and the attempting student as `ABSENT`. Under Phase II hardening:
1. **Original Student Preservation**: The original student's verified `PRESENT` record in `student_attendance` is never modified or corrupted.
2. **Suspicious Proxy Logging**: `attendance_session_logs` (expanded by migration `0040_proxy_attendance_review.sql` and `src/db/baseline-rules.js` Rule 40) records `status = 'SUSPICIOUS_PROXY'`, `review_status = 'PENDING'`, `matched_student_id`, and returns HTTP `403`.
3. **Real-Time Faculty Alert**: Broadcasts `PROXY_ATTEMPTED` via SSE; `FacultyAttendanceContext.js` displays an amber collision toast and dispatches `kucet:proxy-event-logged`.
4. **Auditable Faculty Resolution (`GET/POST /api/staff/faculty/attendance/proxy-reviews`)**:
   - Mounted via [`ProxyReviewPanel.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/components/staff/faculty/ProxyReviewPanel.js) inside `AttendanceSheet.js`.
   - Authorized faculty, substitute faculty, HOD (within branch), First-Year Coordinator (Sem 1–2), Principal, or Admin resolve pending events atomically inside `db.transaction()`:
     - `LEGITIMATE_SHARED_DEVICE` → marks attempting student `PRESENT` and logs `PROXY_REVIEW_LEGITIMATE` in `attendance_audit_logs`.
     - `CONFIRMED_PROXY` → marks attempting student `ABSENT` and logs `PROXY_REVIEW_CONFIRMED` in `attendance_audit_logs`.
   - Invalidates `UnifiedAttendanceRepository.invalidateStreakSnapshots()` and writes an institutional `logAudit()` entry.

---

## 17. Cross-References

- Examinations & Evaluation System: [examinations.md](./examinations.md)
- Institutional Reports & Attendance Archival: [reports.md](./reports.md)
- Database Attendance Schema: [schema.md](../database/schema.md)
- Troubleshooting & Common Errors: [common-errors.md](../troubleshooting/common-errors.md)
- Student Request System: [requests.md](./requests.md)

