# Common Runtime & Build Errors Catalog & Resolution Protocols

## 1. Catalog of Frequent Runtime & Build Errors

This catalog provides definitive root-cause analyses and exact remediation commands for common runtime errors and build failures encountered in the KUCET Management System.

```mermaid
flowchart TD
    ErrorEvent[Error Encountered] --> MatchCatalog{Match Error Signature}
    
    MatchCatalog -->|TypeError PDF| FixPDF[Apply InstitutionAssetService Base64 Fallback]
    MatchCatalog -->|CORS / CSP| FixCSP[Update Nginx & next.config.js CSP Headers]
    MatchCatalog -->|EACCES Storage| FixPerms[chown -R 1001:1001 /var/www/kucet-storage]
    MatchCatalog -->|ECONNREFUSED DB| FixDB[Verify MySQL Health & Container Network]
    MatchCatalog -->|HTTP 429 Limit| FixRate[Flush Redis / Adjust Rate Limiter Window]
    MatchCatalog -->|MODULE_NOT_FOUND| FixBuild[Copy public & .next/static in Standalone Dockerfile]
```

---

### 1.1 `TypeError: Cannot read properties of undefined` in PDF Generation

* **Symptom**: Hall ticket or transcript PDF generation fails with `HTTP 500` error: `TypeError: Cannot read properties of undefined (reading 'split')`.
* **Root Cause**: The student profile photo or signature path stored in the database is `null`, or `getAssetUrl()` received an undefined path object, causing standard string processing methods to crash.
* **Resolution Protocol**:
  1. Ensure all asset URL calls route through `InstitutionAssetService` or `getAssetUrl()`, which contain built-in null-guards.
  2. Fall back to standard inline Data URIs or default SVG avatars when image buffers are empty:
```javascript
// Robust PDF Image Fallback Pattern
const avatarDataUrl = await InstitutionAssetService.getAssetDataUrl(student.pfp) 
  || 'data:image/svg+xml;base64,...';
```

---

### 1.2 Content Security Policy (CSP) & CORS Directives Failure

* **Symptom**: Browser console logs `Refused to load the image 'https://res.cloudinary.com/...' because it violates the following Content Security Policy directive: "img-src 'self'"`.
* **Root Cause**: Next.js security headers or Nginx headers restrict image or API connection origins, blocking external CDN resources or cross-origin API calls.
* **Resolution Protocol**:
  1. Update `next.config.js` and `DEPLOYMENT_PACKAGE/nginx/nginx.conf` to explicitly include the missing origin domain in `img-src` and `connect-src`.
  2. Reload Nginx configuration:
```bash
docker compose -f DEPLOYMENT_PACKAGE/docker-compose.yml restart nginx
```

---

### 1.3 Storage Permission Denied (`EACCES: permission denied`)

* **Symptom**: Student upload API fails with error `EACCES: permission denied, open '/app/public/uploads/kucet/students/pfp/abc.webp'`.
* **Root Cause**: Host filesystem directory permissions are owned by `root` (UID 0), preventing the Docker container non-root user (`nextjs`, UID 1001) from writing files.
* **Resolution Protocol**:
  Execute the permission reset command on the VPS host:
```bash
sudo chown -R 1001:1001 /var/www/kucet-storage
sudo chmod -R 755 /var/www/kucet-storage
```

---

### 1.4 Database Connection Refused (`ECONNREFUSED` / `ETIMEDOUT`)

* **Symptom**: API endpoints crash with `Error: connect ECONNREFUSED 127.0.0.1:3306` or `DB connection timeout`.
* **Root Cause**:
  * Inside Docker containers, `DB_HOST` is improperly configured as `localhost` or `127.0.0.1` instead of the Docker Compose service name `db`.
  * MySQL container crashed or reached `max_connections` (150).
* **Resolution Protocol**:
  1. Verify `.env.production` sets `DB_HOST=db`.
  2. Check MySQL container status and inspect logs:
```bash
docker compose -f DEPLOYMENT_PACKAGE/docker-compose.yml ps db
docker logs --tail 50 kucet-cms-db
```
  3. Restart the database service:
```bash
docker compose -f DEPLOYMENT_PACKAGE/docker-compose.yml restart db app
```

---

### 1.5 Rate-Limit HTTP 429 Responses (`Too Many Requests`)

* **Symptom**: Users receive `HTTP 429 Too Many Requests` when navigating administrative pages or logging in.
* **Root Cause**: Upstash Redis or local sliding-window rate limiter keys triggered due to concurrent IP requests or automated monitoring probes.
* **Resolution Protocol**:
  1. Flush rate-limit keys in Redis CLI:
```bash
docker exec -it kucet-cms-redis redis-cli FLUSHDB
```
  2. If using MySQL rate limiting fallback, purge expired rows:
```sql
DELETE FROM rate_limit_attempts WHERE expires_at < NOW();
```

---

### 1.6 Next.js Standalone Module Not Found (`MODULE_NOT_FOUND`)

* **Symptom**: Docker container exits immediately on launch with `Error: Cannot find module '/app/server.js'`.
* **Root Cause**: The Docker build step omitted copying the `.next/standalone` folder or static assets into the runtime container image.
* **Resolution Protocol**:
  Verify [`DEPLOYMENT_PACKAGE/Dockerfile`](file:///D:/User/Desktop/CMS/DEPLOYMENT_PACKAGE/Dockerfile) includes the complete copy steps:
```dockerfile
# Copy standalone runner output
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
```

### 1.7 Backup Concurrency Lock Contention (`Backup operation already in progress`)

* **Symptom**: Scheduled or manual backup triggers return `HTTP 409 Conflict` or log: `Backup or restore operation is already in progress`.
* **Root Cause**: A previous backup or restore process was killed unexpectedly, leaving an orphaned `.backup.lock` file in `/var/kucet-db-backup`.
* **Resolution Protocol**:
  1. `DatabaseBackupService` automatically clears lock files older than 15 minutes.
  2. For immediate administrative override:
```bash
# On VPS Host
sudo rm -f /var/kucet-db-backup/.backup.lock /home/kucet-dev/backups/.backup.lock
```

---

### 1.8 Backup Storage Permission Denied (`/var/kucet-db-backup`)

* **Symptom**: Cron job or app container logs `Permission denied` / `EACCES` on `/var/kucet-db-backup` or `.sql.gz` files.
* **Root Cause**: The host directory or root-created `.sql.gz` files had `0600 root:root` permissions, blocking the `kucet-cms-app` container (`nextjs`, UID/GID `1001`).
* **Resolution Protocol**:
  Apply least-privilege group permissions (never `chmod 777` or world-readable backup files):
```bash
sudo chown root:1001 /var/kucet-db-backup
sudo chmod 2770 /var/kucet-db-backup
sudo chgrp 1001 /var/kucet-db-backup/*.sql.gz /var/kucet-db-backup/*.sha256
sudo chmod 0640 /var/kucet-db-backup/*.sql.gz /var/kucet-db-backup/*.sha256
```

---

### 1.9 Attendance Save Rollback (`[AttendanceSaveRollback]`) & Unset Status
* **Symptom**: Faculty panel logs `[AttendanceSaveRollback]` and displays toast: *"Please set attendance status for all students. (X remaining)"* or rolls back local roster changes.
* **Root Cause**:
  1. **Pre-flight validation**: `FacultyAttendanceContext.js` enforces that every student in `baseStudents` must have a non-null attendance status (`PRESENT`, `ABSENT`, `NCC`, or `MEDICAL`) before invoking the API. If any student row is unmarked, save is blocked client-side.
  2. **Working day calendar validation**: `dateValidation.isValid` verifies the chosen date is an active working day according to the institutional academic calendar.
  3. **Server-side rollback**: If the API call (`POST /api/staff/faculty/attendance`) fails (e.g. 500 error or closed semester), the context rolls back `attendanceStatusMap` and `activeSession` to snapshots taken prior to the save attempt.
* **Resolution Protocol**:
  1. Click **"Confirm All"** or select **"Follow Previous Session"** in the attendance sheet to guarantee all students have an assigned status.
  2. Check the browser console to identify remaining null indices.
  3. If the semester has concluded, verify that the academic session has not been locked by HOD or Admin.

---

### 1.10 Topic Normalization & `.trim is not a function` Error
* **Symptom**: Saving attendance throws `TypeError: explicitTopic.trim is not a function` or crashes on save button click.
* **Root Cause**: Passing React's SyntheticMouseEvent directly into `handleSaveAttendance(e)` when wired to an `onClick` handler caused an event object rather than a string to reach the topic sanitizer.
* **Resolution Protocol**:
  1. The code now strictly type-guards `explicitTopic`:
```javascript
const topicToSave = typeof explicitTopic === 'string' 
  ? explicitTopic 
  : (typeof currentTopicCovered === 'string' ? currentTopicCovered : '');
const cleanTopic = topicToSave.trim() || null;
```
  2. Always invoke `handleSaveAttendance()` with either a verified string or no arguments (allowing it to default to `currentTopicCovered`).

---

### 1.11 Realtime Socket & SSE Timeout in Attendance
* **Symptom**: Realtime connection icon shows disconnected, student live verification events (`STUDENT_VERIFIED`) do not update faculty sheet in real time, or console reports `WebSocket connection to 'ws://.../socket.io/' failed`.
* **Root Cause**: Real-time service (`kucet-cms-realtime`) on port 4000 is stopped, Redis Pub/Sub container is offline, or Nginx WebSocket upgrade headers are missing.
* **Core Architectural Invariant**:
  > **REALTIME DEGRADATION INVARIANT:** Realtime connectivity degradation does NOT block core HTTP functionality. Attendance can still be marked, saved, and retrieved via regular REST API endpoints (`/api/staff/faculty/attendance`).
* **Resolution Protocol**:
  1. Verify Redis health:
```bash
docker exec -it kucet-cms-redis redis-cli ping
```
  2. Verify Realtime container status:
```bash
docker logs --tail 50 kucet-cms-realtime
```
  3. Verify Nginx WebSocket upgrade configuration in `DEPLOYMENT_PACKAGE/nginx/nginx.conf`:
```nginx
location /socket.io/ {
    proxy_pass http://realtime_upstream;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
}
```

---

## 2. Diagnostics Matrix Reference Table

| Error Signature | Impacted Layer | Primary Suspect | Direct Remediation Command |
| :--- | :--- | :--- | :--- |
| `TypeError: Cannot read properties...` | Application / PDF | Null Asset Reference | Wrap asset call in `getAssetUrl()` / `InstitutionAssetService` |
| `CSP Directive Violation` | Security / Edge | Restrictive CSP Header | Add CDN domain to `img-src` in `nginx.conf` |
| `EACCES: permission denied` | Storage / OS | Host File Ownership Mismatch | `chown -R 1001:1001 /var/www/kucet-storage` |
| `ECONNREFUSED` | Database / Network | Incorrect `DB_HOST` setting | Set `DB_HOST=db` in `.env.production` |
| `HTTP 429 Too Many Requests` | Auth / Cache | Rate-Limiter Threshold Exceeded | Run `redis-cli FLUSHDB` |
| `MODULE_NOT_FOUND` | Deployment / Docker | Missing Standalone Copy | Verify Dockerfile `.next/standalone` copy step |
| `Backup lock active` | Backup / Ops | Stale `.backup.lock` file | Remove `/var/kucet-db-backup/.backup.lock` |
| `Backup EACCES` | Backup / Ops | Permissions on `/var/kucet-db-backup` | `chown -R kucet-dev:kucet-dev /var/kucet-db-backup` |

---

## Cross-References

* [System Debugging Guide](./debugging-guide.md)
* [Active Known Issues & Technical Debt](./known-issues.md)
* [Nginx Reverse Proxy Configuration](../deployment/nginx.md)
* [Self-Hosted VPS Storage Architecture](../storage/self-hosted-storage.md)
