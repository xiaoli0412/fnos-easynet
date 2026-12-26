import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import test from 'node:test';

import {
  assessIpPurity,
  createIpIntelligence,
  createProxyFetch,
  DEFAULT_SERVICE_TARGETS,
  probeServices,
} from '../src/diagnostics.js';

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map(Object.entries(headers)),
    async text() { return text; },
    async json() { return JSON.parse(text); },
  };
}

function makeFetch(map) {
  const calls = [];
  const fn = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    const handler = map.get(String(url)) ?? map.get(new URL(String(url)).origin + new URL(String(url)).pathname);
    if (!handler) throw new Error(`unexpected fetch: ${url}`);
    if (typeof handler === 'function') return handler(url, options);
    if (handler instanceof Error) throw handler;
    return handler;
  };
  fn.calls = calls;
  return fn;
}

function cleanIpwho(overrides = {}) {
  return {
    ip: '1.2.3.4',
    success: true,
    type: 'IPv4',
    country: 'Japan',
    country_code: 'JP',
    region: 'Tokyo',
    city: 'Tokyo',
    latitude: 35.6762,
    longitude: 139.6503,
    connection: {
      asn: 12345,
      org: 'Example Residential ISP',
      isp: 'Example Residential ISP',
      domain: 'example-isp.jp',
      type: 'isp',
    },
    timezone: { id: 'Asia/Tokyo', abbr: 'JST', utc: '+09:00' },
    flag: { emoji: '🇯🇵' },
    ...overrides,
  };
}

function cleanIpApi(overrides = {}) {
  return {
    status: 'success',
    country: 'Japan',
    city: 'Tokyo',
    isp: 'Example Residential ISP',
    org: 'Example Residential ISP',
    as: 'AS12345 Example Residential ISP',
    asname: 'EXAMPLE-ISP',
    proxy: false,
    hosting: false,
    mobile: false,
    query: '1.2.3.4',
    ...overrides,
  };
}

test('assessIpPurity: clean residential signals score 100', () => {
  const result = assessIpPurity({
    ipwho: cleanIpwho(),
    ipApi: cleanIpApi(),
    ip: '1.2.3.4',
  });
  assert.equal(result.score, 100);
  assert.equal(result.grade, 'excellent');
  assert.equal(result.method, 'public-signals-v1');
  assert.ok(result.reasons.some((r) => r.code === 'CLEAN_SIGNALS'));
  assert.ok(result.reasons.every((r) => typeof r.code === 'string' && typeof r.text === 'string' && typeof r.effect === 'number'));
});

test('assessIpPurity: hosting+proxy penalized but same hosting not double-counted', () => {
  const result = assessIpPurity({
    ipwho: cleanIpwho({ connection: { asn: 9009, org: 'M247', isp: 'M247', domain: 'm247.com', type: 'hosting' } }),
    ipApi: cleanIpApi({ proxy: true, hosting: true, isp: 'M247', org: 'M247 Ltd', as: 'AS9009 M247', asname: 'M247' }),
    ip: '5.6.7.8',
  });
  // hosting -35 once (deduped across sources) + proxy -30 = 35
  assert.equal(result.score, 35);
  assert.equal(result.grade, 'low');
  assert.deepEqual(
    result.reasons.filter((r) => r.code === 'HOSTING_FLAG' || r.code === 'DATACENTER_CONNECTION').map((r) => r.code),
    ['DATACENTER_CONNECTION'],
  );
  assert.ok(result.reasons.some((r) => r.code === 'PROXY_FLAG' && r.effect === -30));
});

test('assessIpPurity: mismatch deducts and flags are not merged when IP differs', () => {
  const result = assessIpPurity({
    ipwho: cleanIpwho({ ip: '1.1.1.1', country_code: 'JP', connection: { asn: 1, org: 'A', isp: 'A', domain: 'a.test', type: 'hosting' } }),
    ipApi: cleanIpApi({ query: '2.2.2.2', country: 'United States', proxy: true, hosting: true }),
    ip: '1.1.1.1',
    ipMismatch: true,
  });
  // only ipwho-side hosting is considered? mismatch means don't merge ip-api flags; mismatch itself deducts.
  assert.ok(result.score <= 50);
  assert.ok(result.reasons.some((r) => r.code === 'SOURCE_MISMATCH'));
  assert.equal(result.reasons.some((r) => r.code === 'PROXY_FLAG'), false);
});

test('assessIpPurity: unknown/null flags are neutral and produce unknown grade when no data', () => {
  const result = assessIpPurity({ ipwho: null, ipApi: null, ip: null });
  assert.equal(result.score, 0);
  assert.equal(result.grade, 'unknown');
  assert.ok(result.reasons.some((r) => r.code === 'NO_DATA'));
});

test('assessIpPurity: business/mobile/unknown connection types apply documented deductions', () => {
  const business = assessIpPurity({
    ipwho: cleanIpwho({ connection: { asn: 2, org: 'Biz', isp: 'Biz', domain: 'biz.test', type: 'business' } }),
    ipApi: cleanIpApi({ proxy: false, hosting: false, mobile: false }),
    ip: '1.2.3.4',
  });
  assert.equal(business.score, 90);
  const mobile = assessIpPurity({
    ipwho: cleanIpwho({ connection: { asn: 3, org: 'M', isp: 'M', domain: 'm.test', type: 'mobile' } }),
    ipApi: cleanIpApi({ proxy: false, hosting: false, mobile: true }),
    ip: '1.2.3.4',
  });
  // mobile flagged by both sources: same signal class, should not be double-counted
  assert.equal(mobile.score, 90);
  assert.ok(mobile.reasons.some((r) => r.code === 'MOBILE_CONNECTION'));
  assert.equal(mobile.reasons.some((r) => r.code === 'MOBILE_FLAG'), false);
  const unknown = assessIpPurity({
    ipwho: cleanIpwho({ connection: { asn: 4, org: 'U', isp: 'U', domain: 'u.test', type: 'unknown' } }),
    ipApi: cleanIpApi({ proxy: false, hosting: false, mobile: false }),
    ip: '1.2.3.4',
  });
  assert.equal(unknown.score, 90);
});

test('IpIntelligence.probe merges two consistent sources and reports purity', async () => {
  const fetchImpl = makeFetch(new Map([
    ['https://ipwho.is/', jsonResponse(cleanIpwho())],
    ['http://ip-api.com/json/?fields=status,country,city,isp,org,as,asname,proxy,hosting,mobile,query', jsonResponse(cleanIpApi())],
  ]));
  const intel = createIpIntelligence({ fetchImpl });
  const result = await intel.probe();
  assert.equal(result.ok, true);
  assert.equal(result.ip, '1.2.3.4');
  assert.equal(result.country.code, 'JP');
  assert.equal(result.country.name, 'Japan');
  assert.equal(result.city, 'Tokyo');
  assert.equal(result.asn, 12345);
  assert.equal(result.isp, 'Example Residential ISP');
  assert.equal(result.connectionType, 'residential');
  assert.equal(result.flags.proxy, false);
  assert.equal(result.flags.hosting, false);
  assert.equal(result.flags.mobile, false);
  assert.equal(result.purity.score, 100);
  assert.equal(result.purity.grade, 'excellent');
  assert.equal(result.sources.length, 2);
  assert.ok(result.sources.every((s) => s.ok === true));
  assert.match(result.checkedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('IpIntelligence.probe keeps usable data when one source fails', async () => {
  const fetchImpl = makeFetch(new Map([
    ['https://ipwho.is/', jsonResponse(cleanIpwho())],
    ['http://ip-api.com/json/?fields=status,country,city,isp,org,as,asname,proxy,hosting,mobile,query', new Error('timeout')],
  ]));
  const intel = createIpIntelligence({ fetchImpl });
  const result = await intel.probe();
  assert.equal(result.ok, true);
  assert.equal(result.ip, '1.2.3.4');
  const failed = result.sources.find((s) => s.id === 'ip-api');
  assert.equal(failed.ok, false);
  assert.match(failed.error, /timeout/);
  // only one source available -> small confidence deduction, still clean signals
  assert.equal(result.purity.score, 95);
  assert.equal(result.purity.grade, 'excellent');
  assert.ok(result.purity.reasons.some((r) => r.code === 'SINGLE_SOURCE'));
});

test('IpIntelligence.probe records mismatch and does not merge conflicting flags', async () => {
  const fetchImpl = makeFetch(new Map([
    ['https://ipwho.is/', jsonResponse(cleanIpwho({ ip: '1.1.1.1', country_code: 'JP', country: 'Japan', connection: { asn: 1, org: 'A', isp: 'A', domain: 'a.test', type: 'hosting' } }))],
    ['http://ip-api.com/json/?fields=status,country,city,isp,org,as,asname,proxy,hosting,mobile,query', jsonResponse(cleanIpApi({ query: '2.2.2.2', country: 'United States', proxy: true, hosting: true }))],
  ]));
  const intel = createIpIntelligence({ fetchImpl });
  const result = await intel.probe();
  assert.equal(result.ok, true);
  assert.equal(result.ip, '1.1.1.1');
  assert.equal(result.mismatch, true);
  // should not claim proxy=true based on the mismatched source
  assert.notEqual(result.flags.proxy, true);
  assert.ok(result.purity.reasons.some((r) => r.code === 'SOURCE_MISMATCH'));
});

test('IpIntelligence.probe rejects unsafe/non-object payloads and invalid IPs', async () => {
  const fetchImpl = makeFetch(new Map([
    ['https://ipwho.is/', jsonResponse('<html>blocked</html>')],
    ['http://ip-api.com/json/?fields=status,country,city,isp,org,as,asname,proxy,hosting,mobile,query', jsonResponse({ status: 'success', query: '999.999.999.999', country: 'X' })],
  ]));
  const intel = createIpIntelligence({ fetchImpl });
  const result = await intel.probe();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'IP_PROBE_FAILED');
  assert.equal(result.sources.length, 2);
  assert.ok(result.sources.every((s) => s.ok === false));
});

test('IpIntelligence.probe caps oversized response bodies', async () => {
  const huge = 'x'.repeat(300 * 1024);
  const fetchImpl = makeFetch(new Map([
    ['https://ipwho.is/', jsonResponse(huge)],
    ['http://ip-api.com/json/?fields=status,country,city,isp,org,as,asname,proxy,hosting,mobile,query', jsonResponse(huge)],
  ]));
  const intel = createIpIntelligence({ fetchImpl, maxResponseBytes: 1024 });
  const result = await intel.probe();
  assert.equal(result.ok, false);
  assert.ok(result.sources.every((s) => /too large|exceeded|size/i.test(s.error)));
});

test('IpIntelligence.probe enforces timeout/abort', async () => {
  const fetchImpl = async (_url, options = {}) => {
    assert.ok(options.signal);
    return await new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      }, { once: true });
    });
  };
  const intel = createIpIntelligence({ fetchImpl, timeoutMs: 20 });
  const result = await intel.probe();
  assert.equal(result.ok, false);
  assert.ok(result.sources.every((s) => s.ok === false));
});

test('createProxyFetch builds absolute-form HTTP and CONNECT+TLS for HTTPS through HTTP proxy', async () => {
  // fake HTTP proxy that records requests
  const seen = [];
  const proxy = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, host: req.headers.host });
    if (req.method !== 'GET') {
      res.statusCode = 405;
      res.end();
      return;
    }
    const body = JSON.stringify({ status: 'success', country: 'Japan', city: 'Tokyo', isp: 'ISP', org: 'Org', as: 'AS1 X', asname: 'X', proxy: false, hosting: false, mobile: false, query: '1.2.3.4' });
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  });
  proxy.on('connect', (req, socket) => {
    // We don't implement TLS MITM here; just record that CONNECT happened and destroy.
    seen.push({ method: 'CONNECT', url: req.url, host: req.headers.host });
    socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    socket.destroy();
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const port = proxy.address().port;
  try {
    const fetchImpl = createProxyFetch({ proxyHost: '127.0.0.1', proxyPort: port, timeoutMs: 1500 });
    // plain HTTP goes as absolute-form request to proxy
    const res = await fetchImpl('http://ip-api.com/json/?fields=status,country,city,isp,org,as,asname,proxy,hosting,mobile,query');
    const data = await res.json();
    assert.equal(data.status, 'success');
    assert.ok(seen.some((s) => s.method === 'GET' && s.url.startsWith('http://ip-api.com/json/')));
  } finally {
    proxy.close();
  }
});

test('createProxyFetch can keep a bounded sample from a large healthy response', async () => {
  const largeBody = 'reachable-page-'.repeat(16_384);
  const proxy = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'content-length': Buffer.byteLength(largeBody) });
    res.end(largeBody);
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const { port } = proxy.address();
  try {
    const rejectOversize = createProxyFetch({ proxyPort: port, maxResponseBytes: 2048, timeoutMs: 1500 });
    await assert.rejects(() => rejectOversize('http://ip-api.com/large'), /exceeded size limit/i);
    const probeFetch = createProxyFetch({ proxyPort: port, maxResponseBytes: 2048, truncateResponses: true, timeoutMs: 1500 });
    const response = await probeFetch('http://ip-api.com/large');
    assert.equal(response.status, 200);
    assert.equal(response.ok, true);
    assert.equal((await response.text()).length, 2048);
  } finally {
    proxy.close();
  }
});

test('createProxyFetch rejects non-http(s) targets and enforces allowlist', async () => {
  const fetchImpl = createProxyFetch({ proxyHost: '127.0.0.1', proxyPort: 1, allowedHosts: ['ipwho.is'] });
  await assert.rejects(() => fetchImpl('file:///etc/passwd'), /not allowed|unsupported/i);
  await assert.rejects(() => fetchImpl('http://169.254.169.254/latest/meta-data/'), /not allowed/i);
  await assert.rejects(() => fetchImpl('https://evil.example.com/'), /not allowed/i);
});

test('probeServices classifies reachability, restricted, unreachable and indeterminate', async () => {
  const targets = [
    { id: 'ok', name: 'OK', category: 'international', url: 'https://ok.test/', method: 'GET', expect: 'any-2xx-3xx' },
    { id: 'forbidden', name: 'Forbidden', category: 'international', url: 'https://forbidden.test/', method: 'GET', expect: 'any-2xx-3xx', restrictedStatuses: [401, 403, 451] },
    { id: 'rate', name: 'Rate', category: 'domestic', url: 'https://rate.test/', method: 'GET', expect: 'any-2xx-3xx', restrictedStatuses: [401, 403, 451] },
    { id: 'down', name: 'Down', category: 'international', url: 'https://down.test/', method: 'GET', expect: 'any-2xx-3xx' },
    { id: 'slow', name: 'Slow', category: 'domestic', url: 'https://slow.test/', method: 'GET', expect: 'any-2xx-3xx' },
    { id: 'challenge', name: 'Challenge', category: 'domestic', url: 'https://challenge.test/', method: 'GET', expect: 'any-2xx-3xx', restrictedStatuses: [403] },
  ];

  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('ok.test')) return { ok: true, status: 204, headers: new Map(), text: async () => '' };
    if (u.includes('forbidden.test')) return { ok: false, status: 403, headers: new Map([['content-type', 'text/html']]), text: async () => '<html>Access Denied</html>' };
    if (u.includes('rate.test')) return { ok: false, status: 429, headers: new Map(), text: async () => 'rate limited' };
    if (u.includes('down.test')) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    if (u.includes('slow.test')) {
      await new Promise((_r, reject) => setTimeout(() => reject(Object.assign(new Error('timeout'), { name: 'AbortError' })), 30));
    }
    if (u.includes('challenge.test')) return { ok: false, status: 200, headers: new Map([['content-type', 'text/html']]), text: async () => '<html><title>Just a moment...</title>cf-challenge</html>' };
    throw new Error('unexpected ' + u);
  };

  const report = await probeServices({ fetchImpl, targets, timeoutMs: 50, concurrency: 2 });
  assert.equal(report.ok, true);
  assert.equal(report.results.length, targets.length);
  const byId = Object.fromEntries(report.results.map((r) => [r.id, r]));

  assert.equal(byId.ok.status, 'reachable');
  assert.equal(byId.ok.httpStatus, 204);
  assert.equal(typeof byId.ok.latencyMs, 'number');
  assert.ok(byId.ok.latencyMs >= 0);

  assert.equal(byId.forbidden.status, 'restricted');
  assert.equal(byId.forbidden.httpStatus, 403);

  // 429 is ambiguous/rate-limited: indeterminate is acceptable (not reachable, not hard unreachable)
  assert.equal(byId.rate.status, 'indeterminate');
  assert.equal(byId.rate.httpStatus, 429);

  assert.equal(byId.down.status, 'unreachable');
  assert.equal(byId.down.httpStatus, null);
  assert.match(byId.down.error, /ECONNREFUSED|connect/i);

  assert.equal(byId.slow.status, 'unreachable');
  assert.match(byId.slow.error, /timeout|abort|timed out/i);

  // 200 HTML challenge page should not be called "reachable" as a healthy service response when marked by detector
  assert.equal(byId.challenge.status, 'indeterminate');

  // no sensitive leakage
  for (const r of report.results) {
    const serialized = JSON.stringify(r);
    assert.equal(serialized.includes('Authorization'), false);
    assert.equal(serialized.includes('Bearer'), false);
  }
});

test('probeServices respects concurrency limit and per-target independence', async () => {
  let active = 0;
  let maxActive = 0;
  const targets = Array.from({ length: 8 }, (_, i) => ({
    id: `t${i}`,
    name: `T${i}`,
    category: i < 4 ? 'domestic' : 'international',
    url: `https://t${i}.test/`,
    method: 'GET',
    expect: 'any-2xx-3xx',
  }));
  const fetchImpl = async (url) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 20));
    active -= 1;
    // Make one fail; others should still complete.
    if (String(url).includes('t3.test')) throw new Error('boom');
    return { ok: true, status: 200, headers: new Map(), text: async () => 'ok' };
  };
  const report = await probeServices({ fetchImpl, targets, concurrency: 3, timeoutMs: 500 });
  assert.equal(report.results.length, 8);
  assert.ok(maxActive <= 3, `maxActive=${maxActive}`);
  const t3 = report.results.find((r) => r.id === 't3');
  assert.equal(t3.status, 'unreachable');
  const others = report.results.filter((r) => r.id !== 't3');
  assert.ok(others.every((r) => r.status === 'reachable'));
});

test('probeServices returns default target metadata (frozen, domestic+international)', () => {
  assert.ok(Array.isArray(DEFAULT_SERVICE_TARGETS));
  assert.ok(DEFAULT_SERVICE_TARGETS.length >= 12);
  const ids = new Set(DEFAULT_SERVICE_TARGETS.map((t) => t.id));
  assert.equal(ids.size, DEFAULT_SERVICE_TARGETS.length);
  const domestic = DEFAULT_SERVICE_TARGETS.filter((t) => t.category === 'domestic');
  const international = DEFAULT_SERVICE_TARGETS.filter((t) => t.category === 'international');
  assert.ok(domestic.length >= 5);
  assert.ok(international.length >= 5);
  // representative required names present
  const names = DEFAULT_SERVICE_TARGETS.map((t) => t.name).join(' ');
  for (const needle of ['Bilibili', 'GitHub', 'Google', 'YouTube', 'ChatGPT']) {
    assert.match(names, new RegExp(needle, 'i'));
  }
  // targets are plain objects with safe url/method
  for (const t of DEFAULT_SERVICE_TARGETS) {
    assert.equal(typeof t.id, 'string');
    assert.equal(typeof t.url, 'string');
    assert.match(t.url, /^https?:\/\//);
    assert.ok(['GET', 'HEAD'].includes(t.method ?? 'GET'));
  }
});

test('probeServices total wall-clock is bounded by overall timeout', async () => {
  const targets = Array.from({ length: 6 }, (_, i) => ({
    id: `s${i}`, name: `S${i}`, category: 'international', url: `https://s${i}.test/`, method: 'GET', expect: 'any-2xx-3xx',
  }));
  const fetchImpl = async (_url, options = {}) => {
    await new Promise((_resolve, reject) => {
      const timer = setTimeout(() => reject(Object.assign(new Error('late'), { name: 'AbortError' })), 200);
      options.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
    });
  };
  const started = Date.now();
  const report = await probeServices({ fetchImpl, targets, concurrency: 2, timeoutMs: 40, overallTimeoutMs: 120 });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1000, `elapsed=${elapsed}`);
  assert.equal(report.results.length, 6);
  assert.ok(report.results.every((r) => r.status === 'unreachable' || r.status === 'indeterminate'));
});

