// KUCET CMS - Production Service Worker
// Version: v9 (True Reload Recovery & Retry Loop Elimination)
const CACHE_VERSION = 'v9';
const CACHE_NAME = `kucet-cms-${CACHE_VERSION}`;
const OFFLINE_URL = '/offline';

const PRECACHE_ASSETS = [
  '/offline',
  '/favicon.ico',
  '/manifest.json',
  '/manifest.webmanifest',
  '/assets/ku-college-logo.png'
  // NOTE: Do NOT precache '/' — it redirects based on auth state (middleware)
  // and caching a stale redirect would break the multi-role login flow.
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        for (const asset of PRECACHE_ASSETS) {
          try {
            await cache.add(asset);
          } catch (err) {
            // Non-fatal: individual asset failure should not break service worker registration
            console.warn('[SW] Precache item failed:', asset, err?.message || err);
          }
        }
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) => {
        return Promise.all(
          cacheNames.map((name) => {
            if (name.startsWith('kucet-cms-') && name !== CACHE_NAME) {
              return caches.delete(name);
            }
          })
        );
      })
      .then(() => self.clients.claim())
  );
});

// Explicit cache management & version query messages
self.addEventListener('message', (event) => {
  if (!event.data) return;

  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (event.data.type === 'CLEAR_ALL_CACHES' || event.data.type === 'LOGOUT') {
    event.waitUntil(
      caches.keys().then((cacheNames) => {
        return Promise.all(cacheNames.map((name) => caches.delete(name)));
      })
    );
  } else if (event.data.type === 'GET_VERSION') {
    if (event.ports && event.ports[0]) {
      event.ports[0].postMessage({ version: CACHE_VERSION, cacheName: CACHE_NAME });
    }
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // 1. CRITICAL INVARIANT: ALL /api/* requests and non-GET methods MUST BYPASS SW cache completely.
  // Dynamic API routes represent authenticated user session data and must NEVER be cached by the Service Worker.
  if (url.pathname.startsWith('/api/') || request.method !== 'GET') {
    return;
  }

  // 2. Ignore non-HTTP(S) schemes (e.g. chrome-extension://)
  if (!url.protocol.startsWith('http')) {
    return;
  }

  // 3. Next.js RSC flight payloads, pre-fetches, and data chunks MUST BYPASS Service Worker cache
  if (url.searchParams.has('_rsc') || request.headers.get('RSC') === '1' || url.pathname.startsWith('/_next/data/')) {
    return;
  }

  // 3. Navigation requests (HTML page loads) MUST always prioritize network.
  // Auth middleware returns different responses (redirects vs. 200) based on dynamic cookie state.
  if (request.mode === 'navigate') {
    // CRITICAL: Do not intercept the root path '/' or auth routes. 
    // They return 303 Redirects with Set-Cookie headers. Fetching them via SW with redirect: 'follow' 
    // strips the Set-Cookie headers, causing an infinite auth loop.
    if (url.pathname === '/' || url.pathname.startsWith('/api/')) {
      return;
    }

    event.respondWith(
      (async () => {
        try {
          // Explicitly construct Request with redirect: 'follow'.
          // When request.mode === 'navigate', the browser specifies redirect: 'manual'.
          // Passing that directly into fetch() causes an opaqueredirect on HTTP 3xx responses
          // (such as unauthenticated 303 redirects or role-based dashboard redirects).
          // Returning an opaqueredirect to respondWith() throws a TypeError in Chromium/WebKit,
          // which mistakenly triggers the catch block and traps the user in the offline fallback page.
          const fetchRequest = new Request(request.url, {
            method: 'GET',
            headers: request.headers,
            credentials: request.credentials,
            cache: 'no-cache',
            redirect: 'follow',
          });
          const response = await fetch(fetchRequest);
          if (response.redirected) {
            return Response.redirect(response.url, 303);
          }
          return response;
        } catch (_error) {
          // Network request failed — try serving cached offline page
          const offlineResponse = await caches.match(OFFLINE_URL);
          if (offlineResponse) return offlineResponse;

          // Auto-reconnecting HTML fallback with background health polling
          const fallbackHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
  <title>KUCET CMS - Reconnecting</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0b192c; color: #f8fafc; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; text-align: center; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 36px 28px; max-width: 440px; width: 100%; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.4); }
    .icon { width: 56px; height: 56px; margin: 0 auto 20px; background: rgba(234, 179, 8, 0.15); border-radius: 50%; display: flex; align-items: center; justify-content: center; color: #eab308; }
    h1 { font-size: 20px; font-weight: 700; margin-bottom: 10px; color: #f8fafc; }
    p { font-size: 14px; color: #94a3b8; line-height: 1.6; margin-bottom: 24px; }
    .status { font-size: 12px; color: #38bdf8; display: flex; align-items: center; justify-content: center; gap: 8px; margin-bottom: 24px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #38bdf8; animation: pulse 1.5s infinite; }
    @keyframes pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.4; transform: scale(0.8); } }
    .btn { display: inline-block; background: #2563eb; color: #fff; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 14px; border: none; cursor: pointer; transition: background 0.15s; width: 100%; }
    .btn:hover { background: #1d4ed8; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>
    </div>
    <h1>Reconnecting to Campus Portal</h1>
    <p>Network connectivity was briefly interrupted. The system is continuously monitoring the connection and will automatically return to the portal once restored.</p>
    <div class="status"><span class="dot"></span> <span id="status-text">Checking campus server status...</span></div>
    <button class="btn" id="retry-btn" onclick="checkNow()">Retry Now</button>
  </div>
  <script>
    var isRestoring = false;
    var pollTimer = null;
    function doRestore() {
      if (isRestoring) return;
      isRestoring = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (window.location.pathname === '/offline') {
        window.location.replace('/');
        return;
      }
      window.location.reload();
    }
    async function checkNow() {
      var statusEl = document.getElementById('status-text');
      if (statusEl) statusEl.textContent = 'Checking campus server status...';
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (res.ok) {
          doRestore();
          return;
        }
      } catch (_e) {}
      if (statusEl) statusEl.textContent = 'Campus server still unreachable — retrying automatically...';
    }
    pollTimer = setInterval(async () => {
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (res.ok) {
          doRestore();
        }
      } catch (_e) {}
    }, 3000);
  </script>
</body>
</html>`;

          return new Response(fallbackHtml, {
            status: 200,
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store, no-cache, must-revalidate',
            },
          });
        }
      })()
    );
    return;
  }

  // 4. Next.js Static Assets & Chunks (/_next/static/...)
  // Immutable hashed assets are served directly from the browser's HTTP cache.
  // Do NOT intercept and return synthetic 503s on 404s, so that Next.js client-side
  // ChunkLoadError handlers can cleanly catch missing chunks and trigger auto-reload.
  if (url.pathname.startsWith('/_next/static/chunks/') || url.pathname.startsWith('/_next/static/')) {
    return;
  }

  // 5. Cache static web assets (images, fonts, stylesheets, icons) with Stale-While-Revalidate
  const isStaticMediaAsset =
    url.pathname.startsWith('/assets/') ||
    url.pathname.match(/\.(png|jpg|jpeg|svg|gif|webp|woff2|woff|ttf|ico)$/i);

  if (isStaticMediaAsset) {
    event.respondWith(
      (async () => {
        const cachedResponse = await caches.match(request);

        const fetchPromise = (async () => {
          try {
            const networkResponse = await fetch(request);
            if (networkResponse && networkResponse.ok) {
              const responseForCache = networkResponse.clone();
              const cache = await caches.open(CACHE_NAME);
              await cache.put(request, responseForCache);
            }
            return networkResponse;
          } catch (_error) {
            return null;
          }
        })();

        if (cachedResponse) {
          // Serve from cache immediately; update in background
          fetchPromise.catch(() => {});
          return cachedResponse;
        }

        const networkRes = await fetchPromise;
        if (networkRes) {
          return networkRes;
        }

        return new Response('Asset Unavailable', { status: 404, statusText: 'Not Found' });
      })()
    );
  }
});

// Web Push Notification Support
self.addEventListener('push', (event) => {
  if (!event.data) return;

  try {
    const data = event.data.json();
    const title = data.title || 'KUCET CMS Notification';
    const options = {
      body: data.body || '',
      icon: data.icon || '/favicon.ico',
      badge: '/favicon.ico',
      data: {
        url: data.url || '/',
        ...data.data,
      },
      tag: data.category || 'general',
      renotify: true,
    };

    event.waitUntil(self.registration.showNotification(title, options));
  } catch (_e) {
    const rawText = event.data.text();
    event.waitUntil(
      self.registration.showNotification('KUCET CMS', {
        body: rawText,
        icon: '/favicon.ico',
      })
    );
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl = event.notification.data?.url || '/';
  const targetUrl = typeof rawUrl === 'string' && rawUrl.startsWith('/') ? rawUrl : '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url && 'focus' in client) {
          if ('navigate' in client && !client.url.endsWith(targetUrl)) {
            return client.navigate(targetUrl).then((c) => (c ? c.focus() : client.focus()));
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

// ==========================================
// BACKGROUND SYNC API SUPPORT (PROGRESSIVE ENHANCEMENT)
// ==========================================
// Where supported by the browser engine (Chromium, Chrome on Android, Edge),
// this event executes even after the browser window or tab has been closed,
// as soon as reliable network connectivity is re-established.
// On unsupported browsers (Safari, Firefox, iOS WebKit), the system gracefully
// falls back to durable foreground synchronization (online event + mount refresh).

const OFFLINE_DB_NAME = 'KUCET_CMS_OFFLINE';
const OFFLINE_DB_VERSION = 2;
const OFFLINE_PENDING_STORE = 'pending_attendance';

function openOfflineDBForSync() {
  return new Promise((resolve, reject) => {
    if (!self.indexedDB) {
      return reject(new Error('IndexedDB unavailable in Service Worker scope'));
    }
    const request = self.indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Failed to open IndexedDB in SW'));
    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(OFFLINE_PENDING_STORE)) {
        const pStore = db.createObjectStore(OFFLINE_PENDING_STORE, { keyPath: 'id', autoIncrement: true });
        pStore.createIndex('idx_assignment_date_sess', ['assignment_id', 'date', 'session'], { unique: false });
        pStore.createIndex('idx_client_op_id', 'client_op_id', { unique: false });
        pStore.createIndex('idx_sync_status', 'sync_status', { unique: false });
      }
      if (!db.objectStoreNames.contains('attendance_drafts')) {
        const dStore = db.createObjectStore('attendance_drafts', { keyPath: 'id' });
        dStore.createIndex('idx_assignment', 'assignment_id', { unique: false });
        dStore.createIndex('idx_faculty', 'faculty_id', { unique: false });
        dStore.createIndex('idx_updated', 'updated_at', { unique: false });
      }
    };
  });
}

async function syncPendingAttendanceFromSW() {
  let db;
  try {
    db = await openOfflineDBForSync();
  } catch (err) {
    console.warn('[SW BackgroundSync] Could not open IndexedDB:', err);
    return;
  }

  // 1. Read pending records
  const pendingRecords = await new Promise((resolve, reject) => {
    const tx = db.transaction([OFFLINE_PENDING_STORE], 'readonly');
    const store = tx.objectStore(OFFLINE_PENDING_STORE);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });

  const validRecords = pendingRecords.filter((r) => r.sync_status !== 'FAILED');
  if (validRecords.length === 0) {
    return;
  }

  const payload = {
    records: validRecords.map((item) => ({
      id: item.client_op_id || item.id,
      client_op_id: item.client_op_id,
      assignment_id: Number(item.assignment_id),
      date: item.date,
      session: Number(item.session),
      topic_covered: item.topic_covered,
      attendance_data: item.attendance_data,
    })),
  };

  try {
    const res = await fetch('/api/staff/faculty/attendance/bulk-sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify(payload),
    });

    if (res.status === 401 || res.status === 403) {
      console.warn('[SW BackgroundSync] Auth credentials invalid or expired. Preserving queue for foreground re-auth.');
      return;
    }

    if (!res.ok) {
      throw new Error(`Server returned HTTP ${res.status}`);
    }

    const data = await res.json();
    const syncedIds = new Set(data.synced_ids || []);
    const errorMap = new Map((data.errors || []).map((e) => [e.id, e.error]));

    // Update / Delete in IndexedDB
    await new Promise((resolve, reject) => {
      const tx = db.transaction([OFFLINE_PENDING_STORE], 'readwrite');
      const store = tx.objectStore(OFFLINE_PENDING_STORE);
      const getAllReq = store.getAll();

      getAllReq.onsuccess = () => {
        const allItems = getAllReq.result || [];
        for (const item of allItems) {
          const identifier = item.client_op_id || item.id;
          if (syncedIds.has(identifier) || syncedIds.has(item.id)) {
            store.delete(item.id);
          } else if (errorMap.has(identifier) || errorMap.has(item.id)) {
            store.put({
              ...item,
              sync_status: 'FAILED',
              last_error: errorMap.get(identifier) || errorMap.get(item.id),
              updated_at: Date.now(),
            });
          }
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    // Notify any active clients that sync succeeded
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      client.postMessage({
        type: 'ATTENDANCE_SYNCED',
        synced_count: data.synced_count || syncedIds.size,
      });
    }
  } catch (fetchErr) {
    console.error('[SW BackgroundSync] Fetch failed, scheduling retry with backoff:', fetchErr);
    // Rethrowing tells the browser engine to reschedule this sync event when connectivity permits
    throw fetchErr;
  }
}

self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-attendance') {
    event.waitUntil(syncPendingAttendanceFromSW());
  }
});
