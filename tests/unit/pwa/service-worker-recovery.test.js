import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const SW_PATH = path.resolve(process.cwd(), 'public/sw.js');

function loadServiceWorkerHarness({ fetchImpl, cachedOffline = null, existingCaches = [] } = {}) {
  const listeners = new Map();
  const deletedCaches = [];
  const cachesMock = {
    open: vi.fn(async () => ({ add: vi.fn(), put: vi.fn() })),
    keys: vi.fn(async () => [...existingCaches]),
    delete: vi.fn(async (name) => {
      deletedCaches.push(name);
      return true;
    }),
    match: vi.fn(async () => cachedOffline),
  };

  class MockRequest {
    constructor(url, init = {}) {
      this.url = url;
      this.method = init.method || 'GET';
      this.headers = init.headers || new Headers();
      this.credentials = init.credentials || 'same-origin';
      this.cache = init.cache || 'default';
      this.redirect = init.redirect || 'follow';
    }
  }

  class MockResponse {
    constructor(body, init = {}) {
      this._body = body;
      this.status = init.status || 200;
      this.headers = new Headers(init.headers || {});
      this.ok = this.status >= 200 && this.status < 300;
    }
    async text() {
      return String(this._body ?? '');
    }
    clone() {
      return new MockResponse(this._body, { status: this.status, headers: this.headers });
    }
  }
  MockResponse.redirect = (url, status = 302) => {
    const r = new MockResponse('', { status, headers: { Location: url } });
    r.redirected = true;
    return r;
  };

  const sandbox = {
    self: {
      addEventListener: (name, fn) => listeners.set(name, fn),
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn(), matchAll: vi.fn(async () => []) },
      registration: { showNotification: vi.fn() },
    },
    caches: cachesMock,
    fetch: fetchImpl || vi.fn(),
    Request: MockRequest,
    Response: MockResponse,
    Headers,
    URL,
    console,
    Promise,
  };

  const source = fs.readFileSync(SW_PATH, 'utf8');
  vm.runInNewContext(source, sandbox, { filename: 'public/sw.js' });
  return { listeners, sandbox, deletedCaches, cachesMock };
}

function extractFallbackScript(html) {
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!match) throw new Error('No inline <script> found in SW fallbackHtml');
  return match[1];
}

function runFallbackScript(scriptBody, { pathname, fetchImpl }) {
  const statusEl = { textContent: '' };
  const reload = vi.fn();
  const replace = vi.fn();
  const clearIntervalMock = vi.fn();
  const intervals = [];

  const ctx = {
    window: {
      location: {
        pathname,
        reload,
        replace,
      },
    },
    document: {
      getElementById: (id) => (id === 'status-text' ? statusEl : null),
    },
    fetch: fetchImpl,
    setInterval: (fn) => {
      intervals.push(fn);
      return intervals.length;
    },
    clearInterval: clearIntervalMock,
    Promise,
  };

  vm.runInNewContext(scriptBody, ctx);
  return { ctx, reload, replace, statusEl, intervals, clearIntervalMock };
}

describe('Service Worker Recovery & Navigation (KUCET-AVL-02)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('bypasses /, /api/*, and _rsc, preserves route on fallbackHtml recovery, and prevents retry loops', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('Network offline'));
    const { listeners } = loadServiceWorkerHarness({ fetchImpl: fetchMock, cachedOffline: null });
    const fetchListener = listeners.get('fetch');
    expect(typeof fetchListener).toBe('function');

    // 1. Root '/' and '/api/*' must NEVER be intercepted
    let respondedRoot = false;
    fetchListener({
      request: { url: 'https://kucet.tech/', method: 'GET', mode: 'navigate', headers: new Headers() },
      respondWith: () => { respondedRoot = true; },
    });
    expect(respondedRoot).toBe(false);

    let respondedApi = false;
    fetchListener({
      request: { url: 'https://kucet.tech/api/events/config', method: 'GET', mode: 'cors', headers: new Headers() },
      respondWith: () => { respondedApi = true; },
    });
    expect(respondedApi).toBe(false);

    // 2. Protected route failure renders fallbackHtml with no-store Cache-Control
    let responsePromise = null;
    fetchListener({
      request: { url: 'https://kucet.tech/student/timetable', method: 'GET', mode: 'navigate', headers: new Headers() },
      respondWith: (p) => { responsePromise = p; },
    });
    expect(responsePromise).not.toBeNull();
    const res = await responsePromise;
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');

    const html = await res.text();
    const scriptBody = extractFallbackScript(html);

    // 3. Repeated Retry Now clicks while server is still down must NOT replace('/') or reload()
    const offlineFetch = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    const offlineRun = runFallbackScript(scriptBody, { pathname: '/student/timetable', fetchImpl: offlineFetch });
    await offlineRun.ctx.checkNow();
    await offlineRun.ctx.checkNow();
    expect(offlineRun.replace).not.toHaveBeenCalled();
    expect(offlineRun.reload).not.toHaveBeenCalled();
    expect(offlineRun.statusEl.textContent).toContain('still unreachable');

    // 4. Concurrent recovery triggers on '/student/timetable' reload ONLY ONCE and preserve route
    const okFetch = vi.fn().mockResolvedValue({ ok: true });
    const routeRun = runFallbackScript(scriptBody, { pathname: '/student/timetable', fetchImpl: okFetch });
    await Promise.all([routeRun.ctx.checkNow(), routeRun.ctx.checkNow(), routeRun.intervals[0]()]);
    expect(routeRun.reload).toHaveBeenCalledTimes(1);
    expect(routeRun.replace).not.toHaveBeenCalled();
    expect(routeRun.clearIntervalMock).toHaveBeenCalledTimes(1);

    // 5. Root '/' recovery invokes reload(), never replace('/')
    const rootRun = runFallbackScript(scriptBody, { pathname: '/', fetchImpl: okFetch });
    await rootRun.ctx.checkNow();
    expect(rootRun.reload).toHaveBeenCalledTimes(1);
    expect(rootRun.replace).not.toHaveBeenCalled();

    // 6. '/offline' route recovery redirects back to '/'
    const offlinePageRun = runFallbackScript(scriptBody, { pathname: '/offline', fetchImpl: okFetch });
    await offlinePageRun.ctx.checkNow();
    expect(offlinePageRun.replace).toHaveBeenCalledWith('/');
    expect(offlinePageRun.reload).not.toHaveBeenCalled();
  });

  it('cleans up old kucet-cms-v* caches on activate without deleting unrelated caches', async () => {
    const { listeners, deletedCaches, sandbox } = loadServiceWorkerHarness({
      existingCaches: ['kucet-cms-v7', 'kucet-cms-v8', 'kucet-cms-v9', 'unrelated-third-party-cache'],
    });
    const activateListener = listeners.get('activate');
    expect(typeof activateListener).toBe('function');

    let waitPromise = null;
    activateListener({
      waitUntil: (p) => { waitPromise = p; },
    });
    await waitPromise;

    expect(deletedCaches).toEqual(['kucet-cms-v7', 'kucet-cms-v8']);
    expect(deletedCaches).not.toContain('kucet-cms-v9');
    expect(deletedCaches).not.toContain('unrelated-third-party-cache');
    expect(sandbox.self.clients.claim).toHaveBeenCalledTimes(1);
  });
});
