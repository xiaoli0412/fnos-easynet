import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { AppError, CoreError } from '../src/errors.js';
import { createRequestHandler } from '../src/http.js';
import { PasswordStore } from '../src/password-store.js';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const INITIAL_PASSWORD = 'unit-initial-qecv-49';
const PASSWORD = 'unit-rotated-vulz-73';

async function server(t, {
  service = {},
  trafficHub = {},
  diagnostics,
  logger = { info() {}, warn() {}, error() {} },
  passwordStore,
  completePasswordChange = true,
  initialPassword = INITIAL_PASSWORD,
} = {}) {
  let auth = passwordStore;
  if (!auth) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'easynet-http-auth-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    auth = new PasswordStore({ filePath: path.join(directory, 'easynet-auth.json'), initialPassword });
    await auth.load();
    if (completePasswordChange) await auth.changePassword(initialPassword, PASSWORD);
  }
  const handler = createRequestHandler({
    webRoot: WEB_ROOT,
    passwordStore: auth,
    service,
    trafficHub,
    diagnostics,
    sessionSecret: 'unit-test-session-secret',
    logger,
  });
  const instance = http.createServer(handler);
  await new Promise((resolve, reject) => {
    instance.once('error', reject);
    instance.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    instance.closeAllConnections?.();
    await new Promise((resolve) => instance.close(resolve));
  });
  const base = `http://127.0.0.1:${instance.address().port}`;
  return { base, instance, auth };
}

async function login(base, password = PASSWORD) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ password }),
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  await response.arrayBuffer();
  return cookie;
}

async function json(response) {
  return JSON.parse(await response.text());
}

test('authentication gate, constant-shape login cookie, logout, and error envelopes', async (t) => {
  let summaryCalls = 0;
  const { base } = await server(t, { service: { async getSummary() { summaryCalls += 1; return { selected: 'DIRECT' }; } } });

  const health = await fetch(`${base}/api/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await json(health), { ok: true, service: 'easynet' });
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.match(health.headers.get('content-security-policy'), /default-src 'self'/);

  assert.deepEqual(await json(await fetch(`${base}/api/auth/status`)), { authenticated: false, mustChangePassword: false });
  for (const request of [
    fetch(`${base}/api/summary`),
    fetch(`${base}/api/events`),
    fetch(`${base}/api/unknown`),
    fetch(`${base}/api/mode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
  ]) {
    const response = await request;
    assert.equal(response.status, 401);
    assert.equal((await json(response)).error.code, 'AUTH_REQUIRED');
  }
  assert.equal(summaryCalls, 0);

  const wrong = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ password: 'wrong-password' }),
  });
  assert.equal(wrong.status, 401);
  assert.equal((await json(wrong)).error.code, 'BAD_PASSWORD');
  assert.equal(wrong.headers.get('set-cookie'), null);
  const wrongType = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ password: 42 }),
  });
  assert.equal(wrongType.status, 401);
  await wrongType.arrayBuffer();

  const accepted = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(await json(accepted), { authenticated: true, mustChangePassword: false });
  const setCookie = accepted.headers.get('set-cookie');
  for (const attribute of ['HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=2592000']) assert.ok(setCookie.includes(attribute));
  assert.equal(setCookie.includes('; Secure'), false);
  const cookie = setCookie.split(';')[0];
  assert.ok(cookie.length > 30);

  assert.deepEqual(await json(await fetch(`${base}/api/auth/status`, { headers: { Cookie: cookie } })), { authenticated: true, mustChangePassword: false });
  assert.deepEqual(await json(await fetch(`${base}/api/auth/status`, { headers: { Cookie: `${cookie}x` } })), { authenticated: false, mustChangePassword: false });
  const summary = await fetch(`${base}/api/summary`, { headers: { Cookie: cookie } });
  assert.equal(summary.status, 200);
  assert.deepEqual(await json(summary), { selected: 'DIRECT' });
  assert.equal(summaryCalls, 1);

  const logout = await fetch(`${base}/api/auth/logout`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', Origin: base },
    body: '{}',
  });
  assert.equal(logout.status, 200);
  assert.deepEqual(await json(logout), { authenticated: false });
  assert.match(logout.headers.get('set-cookie'), /^easynet_session=; HttpOnly; SameSite=Lax; Path=\/; Max-Age=0$/);

  const secure = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base, 'X-Forwarded-Proto': 'https' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(secure.status, 200);
  assert.ok(secure.headers.get('set-cookie').includes('; Secure'));
  await secure.arrayBuffer();
});

test('fresh admin login is forced to rotate its password before any protected API or stream is reachable', async (t) => {
  let summaryCalls = 0;
  let attached = 0;
  const service = {
    async getSummary() { summaryCalls += 1; return { selected: 'DIRECT', mode: 'tun' }; },
    async getNodes() { summaryCalls += 1; return { nodes: [] }; },
    async setMode() { summaryCalls += 1; return {}; },
    async addSubscription() { summaryCalls += 1; return {}; },
    async deleteSubscription() { summaryCalls += 1; return {}; },
  };
  const { base, auth } = await server(t, {
    service,
    trafficHub: { attach() { attached += 1; } },
    initialPassword: 'admin',
    completePasswordChange: false,
  });
  assert.equal(auth.mustChangePassword, true);
  assert.equal(auth.revision, 1);

  const beforeLogin = await json(await fetch(`${base}/api/auth/status`));
  assert.deepEqual(beforeLogin, { authenticated: false, mustChangePassword: false });
  const wrongInitial = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ password: 'not-admin' }),
  });
  assert.equal(wrongInitial.status, 401);
  await wrongInitial.arrayBuffer();

  const accepted = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ password: 'admin' }),
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(await json(accepted), { authenticated: true, mustChangePassword: true });
  const setCookie = accepted.headers.get('set-cookie');
  for (const attribute of ['HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=2592000']) assert.ok(setCookie.includes(attribute));
  const initialCookie = setCookie.split(';')[0];
  assert.match(initialCookie, /^easynet_session=v2\.1\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(await json(await fetch(`${base}/api/auth/status`, { headers: { Cookie: initialCookie } })), {
    authenticated: true,
    mustChangePassword: true,
  });

  const requests = [
    ['GET', '/api/summary'],
    ['GET', '/api/nodes'],
    ['GET', '/api/events'],
    ['POST', '/api/mode', '{"mode":"proxy"}'],
    ['POST', '/api/subscriptions', '{"url":"https://subs.example/feed"}'],
    ['DELETE', '/api/subscriptions/easynet-aaaaaaaaaaaa'],
  ];
  for (const [method, route, body] of requests) {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { Cookie: initialCookie, Origin: base, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body,
    });
    assert.equal(response.status, 403, `${method} ${route}`);
    const payload = await json(response);
    assert.equal(payload.error.code, 'PASSWORD_CHANGE_REQUIRED');
    assert.equal(payload.error.message, '首次登录需先修改初始密码。');
  }
  assert.equal(summaryCalls, 0);
  assert.equal(attached, 0);

  const change = (body, cookie = initialCookie, origin = base) => fetch(`${base}/api/auth/password`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let response = await change({ currentPassword: 'wrong', newPassword: 'A-valid-new-pass-93' });
  assert.equal(response.status, 400);
  assert.equal((await json(response)).error.code, 'INVALID_CURRENT_PASSWORD');
  assert.equal(response.headers.get('set-cookie'), null);
  for (const candidate of ['short', 'admin', '        ', 'x'.repeat(129)]) {
    response = await change({ currentPassword: 'admin', newPassword: candidate });
    assert.equal(response.status, 400);
    assert.equal((await json(response)).error.code, 'WEAK_PASSWORD');
    assert.equal(response.headers.get('set-cookie'), null);
  }
  response = await change({ currentPassword: 'admin', newPassword: 'A-valid-new-pass-93' }, initialCookie, 'https://evil.example');
  assert.equal(response.status, 403);
  assert.equal((await json(response)).error.code, 'ORIGIN_MISMATCH');
  assert.equal(auth.mustChangePassword, true);
  assert.equal(auth.revision, 1);

  const replacement = 'A-valid-new-pass-93';
  response = await change({ currentPassword: 'admin', newPassword: replacement });
  assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { authenticated: true, mustChangePassword: false });
  const rotatedCookie = response.headers.get('set-cookie').split(';')[0];
  assert.match(rotatedCookie, /^easynet_session=v2\.2\.[A-Za-z0-9_-]+$/);
  assert.notEqual(rotatedCookie, initialCookie);
  assert.equal(auth.revision, 2);
  assert.equal(auth.mustChangePassword, false);
  assert.equal(auth.verify(replacement), true);
  assert.equal(auth.verify('admin'), false);

  const staleStatus = await json(await fetch(`${base}/api/auth/status`, { headers: { Cookie: initialCookie } }));
  assert.deepEqual(staleStatus, { authenticated: false, mustChangePassword: false });
  response = await fetch(`${base}/api/summary`, { headers: { Cookie: initialCookie } });
  assert.equal(response.status, 401);
  assert.equal((await json(response)).error.code, 'AUTH_REQUIRED');
  assert.equal(summaryCalls, 0);
  assert.deepEqual(await json(await fetch(`${base}/api/auth/status`, { headers: { Cookie: rotatedCookie } })), {
    authenticated: true,
    mustChangePassword: false,
  });
  response = await fetch(`${base}/api/summary`, { headers: { Cookie: rotatedCookie } });
  assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { selected: 'DIRECT', mode: 'tun' });
  assert.equal(summaryCalls, 1);

  for (const [password, status, mustChange] of [['admin', 401, null], [replacement, 200, false]]) {
    response = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ password }),
    });
    assert.equal(response.status, status);
    if (status === 200) assert.deepEqual(await json(response), { authenticated: true, mustChangePassword: mustChange });
    else {
      assert.equal((await json(response)).error.code, 'BAD_PASSWORD');
      assert.equal(response.headers.get('set-cookie'), null);
    }
  }
});

test('wrong current passwords are rate limited on the authenticated rotation endpoint too', async (t) => {
  const { base, auth } = await server(t, { initialPassword: 'admin', completePasswordChange: false });
  const cookie = await login(base, 'admin');
  const change = (currentPassword) => fetch(`${base}/api/auth/password`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword, newPassword: 'A-valid-new-pass-93' }),
  });
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const response = await change(`wrong-${attempt}`);
    assert.equal(response.status, 400);
    assert.equal((await json(response)).error.code, 'INVALID_CURRENT_PASSWORD');
    assert.equal(response.headers.get('set-cookie'), null);
  }
  const blocked = await change('admin');
  assert.equal(blocked.status, 429);
  assert.equal((await json(blocked)).error.code, 'LOGIN_RATE_LIMIT');
  assert.equal(blocked.headers.get('set-cookie'), null);
  assert.equal(auth.revision, 1);
  assert.equal(auth.mustChangePassword, true);
  assert.equal(auth.verify('admin'), true);
});

test('login failures are rate limited per peer and a later correct password is also held during cooldown', async (t) => {
  const { base } = await server(t);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const response = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ password: `wrong-${attempt}` }),
    });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('set-cookie'), null);
    await response.arrayBuffer();
  }
  const blocked = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(blocked.status, 429);
  assert.equal((await json(blocked)).error.code, 'LOGIN_RATE_LIMIT');
  assert.equal(blocked.headers.get('set-cookie'), null);
});

test('authenticated API dispatches validated actions and requires same-origin JSON for mutations', async (t) => {
  const calls = [];
  const service = {
    setMode: async (mode) => { calls.push(['mode', mode]); return { mode }; },
    selectNode: async (name) => { calls.push(['select', name]); return { group: '节点选择', selected: name }; },
    testDelay: async (name, options) => { calls.push(['delay', name, options]); return { results: [] }; },
    addSubscription: async (input) => { calls.push(['add', input]); return { id: 'easynet-abcdef012345' }; },
    refreshSubscription: async (id) => { calls.push(['refresh', id]); return { id }; },
    deleteSubscription: async (id) => { calls.push(['delete', id]); return { deleted: id }; },
    getNodes: async () => ({ nodes: [] }),
  };
  const { base } = await server(t, { service });
  const cookie = await login(base);
  const post = (route, body, extra = {}) => fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base },
    body: JSON.stringify(body),
    ...extra,
  });

  let response = await post('/api/mode', { mode: 'tun' });
  assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { mode: 'tun' });
  response = await post('/api/proxy/select', { name: 'HKG · Edge 01' });
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  response = await post('/api/nodes/delay', { name: 'HKG · Edge 01', all: true });
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  response = await post('/api/subscriptions', { url: 'https://subs.example/feed', name: '我的订阅' });
  assert.equal(response.status, 201);
  assert.deepEqual(await json(response), { id: 'easynet-abcdef012345' });
  response = await post('/api/subscriptions/easynet-abcdef012345/refresh', {});
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  response = await fetch(`${base}/api/subscriptions/easynet-abcdef012345`, {
    method: 'DELETE',
    headers: { Cookie: cookie, Origin: base },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { deleted: 'easynet-abcdef012345' });
  assert.deepEqual(calls, [
    ['mode', 'tun'],
    ['select', 'HKG · Edge 01'],
    ['delay', 'HKG · Edge 01', { all: true }],
    ['add', { url: 'https://subs.example/feed', name: '我的订阅' }],
    ['refresh', 'easynet-abcdef012345'],
    ['delete', 'easynet-abcdef012345'],
  ]);
  const nodes = await fetch(`${base}/api/nodes`, { headers: { Cookie: cookie } });
  assert.deepEqual(await json(nodes), { nodes: [] });

  const before = calls.length;
  response = await fetch(`${base}/api/mode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'https://evil.example' },
    body: '{"mode":"tun"}',
  });
  assert.equal(response.status, 403);
  assert.equal((await json(response)).error.code, 'ORIGIN_MISMATCH');
  response = await fetch(`${base}/api/mode`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Cookie: cookie, Origin: base },
    body: '{"mode":"tun"}',
  });
  assert.equal(response.status, 415);
  assert.equal((await json(response)).error.code, 'JSON_REQUIRED');
  for (const invalid of ['{"mode":', '[]', 'null']) {
    response = await fetch(`${base}/api/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base },
      body: invalid,
    });
    assert.equal(response.status, 400);
    assert.equal((await json(response)).error.code, 'INVALID_JSON');
  }
  response = await post('/api/mode', { mode: 'tun', padding: 'x'.repeat(17000) });
  assert.equal(response.status, 413);
  assert.equal((await json(response)).error.code, 'BODY_TOO_LARGE');
  response = await post('/api/not-a-route', {});
  assert.equal(response.status, 404);
  assert.equal((await json(response)).error.code, 'NOT_FOUND');
  response = await fetch(`${base}/api/mode`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 404);
  await response.arrayBuffer();
  assert.equal(calls.length, before);
});

test('diagnostics API is authenticated, same-origin, and returns live probe results', async (t) => {
  const calls = [];
  const diagnostics = {
    probeIp: async () => { calls.push('ip'); return { ok: true, ip: '198.51.100.24', purity: { score: 65 } }; },
    probeServices: async () => { calls.push('services'); return { ok: true, results: [] }; },
  };
  const { base } = await server(t, { diagnostics });
  const post = (route, cookie, extra = {}) => fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) },
    body: '{}',
    ...extra,
  });

  for (const route of ['/api/diagnostics/ip', '/api/diagnostics/services']) {
    const anonymous = await post(route, null);
    assert.equal(anonymous.status, 401);
    assert.equal((await json(anonymous)).error.code, 'AUTH_REQUIRED');
  }
  assert.deepEqual(calls, []);

  const cookie = await login(base);
  let response = await post('/api/diagnostics/ip', cookie);
  assert.equal(response.status, 200);
  assert.equal((await json(response)).ip, '198.51.100.24');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  response = await post('/api/diagnostics/services', cookie);
  assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { ok: true, results: [] });
  assert.deepEqual(calls, ['ip', 'services']);

  response = await post('/api/diagnostics/ip', cookie, { headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Cookie: cookie } });
  assert.equal(response.status, 403);
  assert.equal((await json(response)).error.code, 'ORIGIN_MISMATCH');
  assert.equal(calls.length, 2);
});

test('diagnostics API reports unavailable when no probe service is wired', async (t) => {
  const { base } = await server(t);
  const cookie = await login(base);
  for (const route of ['/api/diagnostics/ip', '/api/diagnostics/services']) {
    const response = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
      body: '{}',
    });
    assert.equal(response.status, 501);
    assert.equal((await json(response)).error.code, 'DIAGNOSTICS_UNAVAILABLE');
  }
});

test('service exceptions map to stable envelopes without leaking internals or secrets', async (t) => {
  const errors = [];
  const { base } = await server(t, {
    logger: { info() {}, warn() {}, error: (line) => errors.push(line) },
    service: {
      async getSummary() {
        throw new CoreError('internal controller details', { status: 401, code: 'CORE_HTTP_ERROR' });
      },
      async getNodes() {
        throw new Error('sensitive internal detail');
      },
      async setMode() {
        throw new AppError('当前仍保持原模式。', { status: 409, code: 'TUN_UNAVAILABLE', details: { capability: 'tun' } });
      },
    },
  });
  const cookie = await login(base);
  let response = await fetch(`${base}/api/summary`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 502);
  let body = await json(response);
  assert.equal(body.error.code, 'CORE_UNAVAILABLE');
  assert.match(body.error.message, /认证没有通过/);
  assert.equal(JSON.stringify(body).includes('internal controller details'), false);

  response = await fetch(`${base}/api/nodes`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 500);
  body = await json(response);
  assert.deepEqual(body, { error: { code: 'INTERNAL_ERROR', message: '服务暂时出现异常，请稍后再试。' } });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].includes('sensitive internal detail'), false);

  response = await fetch(`${base}/api/mode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base },
    body: '{"mode":"tun"}',
  });
  assert.equal(response.status, 409);
  assert.deepEqual(await json(response), {
    error: { code: 'TUN_UNAVAILABLE', message: '当前仍保持原模式。', details: { capability: 'tun' } },
  });
});

test('traffic stream is cookie-protected and delegates only after authentication', async (t) => {
  const attached = [];
  const trafficHub = {
    attach(req, res) {
      attached.push(req.url);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.end('event: traffic\ndata: {"current":{}}\n\n');
    },
  };
  const { base } = await server(t, { trafficHub });
  const denied = await fetch(`${base}/api/events`);
  assert.equal(denied.status, 401);
  await denied.arrayBuffer();
  assert.deepEqual(attached, []);
  const cookie = await login(base);
  const accepted = await fetch(`${base}/api/events`, { headers: { Cookie: cookie } });
  assert.equal(accepted.status, 200);
  assert.match(accepted.headers.get('content-type'), /^text\/event-stream/);
  assert.match(await accepted.text(), /^event: traffic/);
  assert.deepEqual(attached, ['/api/events']);
});

test('static shell, type-safe assets, immutable fonts, and path traversal rejection', async (t) => {
  const { base } = await server(t);
  for (const route of ['/', '/nodes', '/subscriptions', '/diagnostics', '/settings', '/history/unknown-client-route']) {
    const response = await fetch(`${base}${route}`);
    assert.equal(response.status, 200, route);
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('cache-control'), 'no-cache');
    assert.match(await response.text(), /assets\/operator\.css/);
  }
  const head = await fetch(`${base}/`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const app = await fetch(`${base}/assets/app.js`);
  assert.equal(app.status, 200);
  assert.equal(app.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(app.headers.get('cache-control'), 'no-cache');
  assert.ok((await app.text()).length > 1000);
  const css = await fetch(`${base}/assets/operator.css`);
  assert.equal(css.status, 200);
  assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
  assert.ok((await css.text()).length > 1000);
  const font = await fetch(`${base}/fonts/geist/geist-latin-wght-normal.woff2`);
  assert.equal(font.status, 200);
  assert.equal(font.headers.get('content-type'), 'font/woff2');
  assert.equal(font.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.ok((await font.arrayBuffer()).byteLength > 1000);
  const svg = await fetch(`${base}/favicon.svg`);
  assert.equal(svg.status, 200);
  assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
  await svg.arrayBuffer();

  for (const route of ['/assets/missing.js', '/assets/%2e%2e%2findex.html', '/.env', '/assets/app.js%00.png']) {
    const response = await fetch(`${base}${route}`);
    assert.equal(response.status, 404, route);
    assert.equal((await json(response)).error.code, 'NOT_FOUND');
  }
  const malformed = await fetch(`${base}/%E0%A4%A`);
  assert.equal(malformed.status, 400);
  assert.equal((await json(malformed)).error.code, 'BAD_PATH');
  const method = await fetch(`${base}/`, { method: 'POST' });
  assert.equal(method.status, 405);
  assert.equal((await json(method)).error.code, 'METHOD_NOT_ALLOWED');
});

test('dispatches subscription activation and groups API', async (t) => {
  const calls = [];
  const service = {
    getGroups: async () => { calls.push(['groups']); return { groups: [], selected: 'DIRECT', selectedBy: 'DIRECT', core: { online: true, version: 'v-test' } }; },
    activateSubscription: async (id) => { calls.push(['activate', id]); return { activated: id, activeSubscriptionId: id }; },
    getSummary: async () => ({ core: { online: true }, subscriptions: [] }),
  };
  const { base } = await server(t, { service });
  const cookie = await login(base);

  let response = await fetch(`${base}/api/groups`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  const groups = await json(response);
  assert.deepEqual(groups.groups, []);
  assert.equal(groups.selected, 'DIRECT');

  response = await fetch(`${base}/api/subscriptions/easynet-abcdef012345/activate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base },
    body: '{}',
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { activated: 'easynet-abcdef012345', activeSubscriptionId: 'easynet-abcdef012345' });

  // origin required
  response = await fetch(`${base}/api/subscriptions/easynet-abcdef012345/activate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'https://evil.example' },
    body: '{}',
  });
  assert.equal(response.status, 403);
  assert.equal((await json(response)).error.code, 'ORIGIN_MISMATCH');

  assert.deepEqual(calls, [['groups'], ['activate', 'easynet-abcdef012345']]);
});

test('proxy/select forwards optional group to service', async (t) => {
  const calls = [];
  const service = {
    selectNode: async (name, group) => { calls.push(['select', name, group]); return { group: group || '节点选择', selected: name }; },
  };
  const { base } = await server(t, { service });
  const cookie = await login(base);
  const response = await fetch(`${base}/api/proxy/select`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base },
    body: JSON.stringify({ name: 'HK-1', group: '节点选择' }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { group: '节点选择', selected: 'HK-1' });
  assert.deepEqual(calls, [['select', 'HK-1', '节点选择']]);
});
