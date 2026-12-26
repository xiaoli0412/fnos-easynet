import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { isIP } from 'node:net';
import { performance } from 'node:perf_hooks';
import { AppError } from './errors.js';

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_OVERALL_TIMEOUT_MS = 15000;
const DEFAULT_CONCURRENCY = 4;
const USER_AGENT = 'EasyNet-Diagnostics/1.0 (+fnos-easynet)';

const IPWHO_URL = 'https://ipwho.is/';
const IPAPI_URL = 'http://ip-api.com/json/?fields=status,country,city,isp,org,as,asname,proxy,hosting,mobile,query';

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function toInt(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function safeString(value, maxLen = 256) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) return trimmed.slice(0, maxLen);
  return trimmed;
}

function safeBoolean(value) {
  return typeof value === 'boolean' ? value : null;
}

function safeNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeIp(value) {
  const s = safeString(value, 64);
  if (!s) return null;
  return isIP(s) ? s : null;
}

function normalizeAsn(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 4294967295) return value;
  if (typeof value === 'string') {
    const m = value.match(/\bAS?(\d{1,10})\b/i) || value.match(/^(\d{1,10})$/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n > 0 && n <= 4294967295) return n;
    }
  }
  return null;
}

function normalizeConnectionType(value) {
  const v = safeString(value, 32)?.toLowerCase();
  if (!v) return 'unknown';
  if (['hosting', 'datacenter', 'cdn', 'cloud'].includes(v)) return 'hosting';
  if (['residential', 'isp'].includes(v)) return 'residential';
  if (['business', 'company', 'corporate', 'education'].includes(v)) return 'business';
  if (['mobile', 'cellular'].includes(v)) return 'mobile';
  return 'unknown';
}

function normalizeError(error) {
  if (!error) return 'unknown error';
  if (error.name === 'AbortError') return 'request timed out';
  const message = typeof error.message === 'string' ? error.message : String(error);
  // Strip internal stack/paths; keep short actionable message.
  return message.replace(/[\r\n\t]+/g, ' ').slice(0, 200) || 'unknown error';
}

function createAbortError() {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

function composeSignal(signal, timeoutMs) {
  const controller = new AbortController();
  const timeout = toInt(timeoutMs);
  let timer = null;
  const onAbort = () => {
    if (!controller.signal.aborted) controller.abort(signal?.reason ?? createAbortError());
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  if (timeout && timeout > 0) {
    timer = setTimeout(() => {
      if (!controller.signal.aborted) controller.abort(createAbortError());
    }, timeout);
  }
  return {
    signal: controller.signal,
    cleanup() {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    },
    abort(reason) {
      if (!controller.signal.aborted) controller.abort(reason ?? createAbortError());
    },
  };
}

async function readBodyLimited(stream, maxBytes, signal, { truncate = false } = {}) {
  const limit = toInt(maxBytes) ?? DEFAULT_MAX_RESPONSE_BYTES;
  const chunks = [];
  let total = 0;
  await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const onData = (chunk) => {
      if (total + chunk.length > limit) {
        if (truncate) {
          const remaining = limit - total;
          if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
          total = limit;
        }
        stream.destroy?.();
        if (truncate) finish(resolve);
        else finish(reject, new AppError('Response body exceeded size limit.', { status: 502, code: 'RESPONSE_TOO_LARGE' }));
        return;
      }
      total += chunk.length;
      chunks.push(chunk);
    };
    const onEnd = () => finish(resolve);
    const onError = (err) => finish(reject, err);
    const onAbort = () => {
      stream.destroy?.();
      finish(reject, createAbortError());
    };
    const cleanup = () => {
      stream.off?.('data', onData);
      stream.off?.('end', onEnd);
      stream.off?.('error', onError);
      stream.off?.('close', onEnd);
      signal?.removeEventListener('abort', onAbort);
    };
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
    stream.on('close', () => {
      // If ended without 'end' event in some edge cases, resolve safely.
      if (!settled) finish(resolve);
    });
  });
  return Buffer.concat(chunks, total).toString('utf8');
}

function makeResponseLike({ status, headers, bodyText }) {
  const normalized = new Map();
  for (const [k, v] of Object.entries(headers || {})) {
    if (Array.isArray(v)) normalized.set(k.toLowerCase(), v.join(', '));
    else if (v != null) normalized.set(k.toLowerCase(), String(v));
  }
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: normalized,
    async text() { return bodyText; },
    async json() { return JSON.parse(bodyText); },
  };
}

function isAllowedTarget(urlString, allowedHosts) {
  let parsed;
  try {
    parsed = new URL(String(urlString));
  } catch {
    return { ok: false, reason: 'invalid URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `unsupported protocol: ${parsed.protocol}` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'URL credentials are not allowed' };
  }
  const host = parsed.hostname.toLowerCase();
  if (!host) return { ok: false, reason: 'missing host' };
  if (isIP(host)) {
    // Disallow direct IP targets by default to avoid SSRF to metadata/local ranges.
    return { ok: false, reason: 'IP literal targets are not allowed' };
  }
  if (allowedHosts instanceof Set && allowedHosts.size > 0 && !allowedHosts.has(host)) {
    return { ok: false, reason: 'target host is not in allowlist' };
  }
  // Block localhost/internal-ish names explicitly.
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, reason: 'local hostnames are not allowed' };
  }
  return { ok: true, parsed, host };
}

function hostHeader(parsed) {
  const port = parsed.port;
  const defaultPort = parsed.protocol === 'https:' ? '443' : '80';
  return port && port !== defaultPort ? `${parsed.hostname}:${port}` : parsed.hostname;
}

export function createProxyFetch({
  proxyHost = '127.0.0.1',
  proxyPort = 7890,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  truncateResponses = false,
  allowedHosts = null,
  userAgent = USER_AGENT,
} = {}) {
  const allow = allowedHosts instanceof Set ? allowedHosts : Array.isArray(allowedHosts) ? new Set(allowedHosts.map((h) => String(h).toLowerCase())) : null;

  return async function proxyFetch(urlString, options = {}) {
    const verdict = isAllowedTarget(urlString, allow);
    if (!verdict.ok) {
      throw new AppError(`Target not allowed: ${verdict.reason}`, { status: 400, code: 'TARGET_NOT_ALLOWED' });
    }
    const { parsed } = verdict;
    const method = (options.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      throw new AppError('Only GET/HEAD are allowed for diagnostics.', { status: 405, code: 'METHOD_NOT_ALLOWED' });
    }
    const { signal, cleanup } = composeSignal(options.signal, options.timeoutMs ?? timeoutMs);
    try {
      if (parsed.protocol === 'http:') {
        return await httpViaProxy({ parsed, method, proxyHost, proxyPort, signal, maxResponseBytes, truncateResponses, userAgent, headers: options.headers });
      }
      return await httpsViaProxyConnect({ parsed, method, proxyHost, proxyPort, signal, maxResponseBytes, truncateResponses, userAgent, headers: options.headers });
    } finally {
      cleanup();
    }
  };
}

function httpViaProxy({ parsed, method, proxyHost, proxyPort, signal, maxResponseBytes, truncateResponses, userAgent, headers }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(value);
    };
    const req = http.request({
      host: proxyHost,
      port: proxyPort,
      method,
      path: parsed.toString(), // absolute-form for proxy HTTP request
      headers: {
        'Host': hostHeader(parsed),
        'User-Agent': userAgent,
        'Accept': 'application/json,text/plain,*/*',
        'Accept-Encoding': 'identity',
        'Connection': 'close',
        'Proxy-Connection': 'close',
        ...(headers && typeof headers === 'object' ? headers : {}),
      },
      signal,
    });
    const onAbort = () => {
      req.destroy(createAbortError());
    };
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    req.on('error', (err) => finish(reject, err));
    req.on('response', async (res) => {
      try {
        const bodyText = method === 'HEAD' ? '' : await readBodyLimited(res, maxResponseBytes, signal, { truncate: truncateResponses });
        // Drain/destroy to avoid socket reuse/leaks.
        if (!res.complete) res.resume();
        res.destroy?.();
        req.destroy?.();
        finish(resolve, makeResponseLike({ status: res.statusCode || 0, headers: res.headers, bodyText }));
      } catch (err) {
        res.destroy?.();
        req.destroy?.();
        finish(reject, err);
      }
    });
    req.end();
  });
}

function httpsViaProxyConnect({ parsed, method, proxyHost, proxyPort, signal, maxResponseBytes, truncateResponses, userAgent, headers }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let connectReq;
    let tlsSocket;
    let req;
    const sockets = new Set();
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      for (const s of sockets) {
        try { s.destroy(); } catch { /* ignore */ }
      }
      fn(value);
    };
    const onAbort = () => {
      const err = createAbortError();
      try { req?.destroy(err); } catch { /* ignore */ }
      try { tlsSocket?.destroy(err); } catch { /* ignore */ }
      try { connectReq?.destroy(err); } catch { /* ignore */ }
      finish(reject, err);
    };

    const targetHost = parsed.hostname;
    const targetPort = parsed.port ? Number(parsed.port) : 443;
    const authority = `${targetHost}:${targetPort}`;

    connectReq = http.request({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      headers: {
        'Host': authority,
        'Proxy-Connection': 'Keep-Alive',
        'User-Agent': userAgent,
      },
      signal,
    });

    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    connectReq.on('error', (err) => finish(reject, err));
    connectReq.on('timeout', () => connectReq.destroy(new Error('proxy connect timeout')));
    connectReq.on('connect', (res, socket, head) => {
      sockets.add(socket);
      if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
        socket.destroy();
        finish(reject, new AppError(`Proxy CONNECT failed with HTTP ${res.statusCode || 0}`, { status: 502, code: 'PROXY_CONNECT_FAILED' }));
        return;
      }
      if (head && head.length > 0) {
        // Unexpected buffered bytes before TLS handshake.
        socket.unshift(head);
      }
      tlsSocket = tls.connect({
        socket,
        servername: targetHost,
        rejectUnauthorized: true,
        ALPNProtocols: ['http/1.1'],
      });
      sockets.add(tlsSocket);
      tlsSocket.on('error', (err) => finish(reject, err));
      tlsSocket.on('secureConnect', () => {
        req = https.request({
          protocol: parsed.protocol,
          host: targetHost,
          port: targetPort,
          method,
          path: `${parsed.pathname || '/'}${parsed.search || ''}`,
          headers: {
            'Host': hostHeader(parsed),
            'User-Agent': userAgent,
            'Accept': 'application/json,text/plain,*/*',
            'Accept-Encoding': 'identity',
            'Connection': 'close',
            ...(headers && typeof headers === 'object' ? headers : {}),
          },
          createConnection: () => tlsSocket,
          agent: false,
          signal,
        });
        req.on('error', (err) => finish(reject, err));
        req.on('response', async (response) => {
          try {
            const bodyText = method === 'HEAD' ? '' : await readBodyLimited(response, maxResponseBytes, signal, { truncate: truncateResponses });
            if (!response.complete) response.resume();
            response.destroy?.();
            req.destroy?.();
            tlsSocket.destroy?.();
            socket.destroy?.();
            finish(resolve, makeResponseLike({ status: response.statusCode || 0, headers: response.headers, bodyText }));
          } catch (err) {
            response.destroy?.();
            req.destroy?.();
            finish(reject, err);
          }
        });
        req.end();
      });
    });

    connectReq.end();
  });
}

function parseJsonObject(text, sourceName) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new AppError(`${sourceName} returned invalid JSON.`, { status: 502, code: 'BAD_UPSTREAM_JSON', cause: error });
  }
  if (!isPlainObject(parsed)) {
    throw new AppError(`${sourceName} returned an unexpected payload.`, { status: 502, code: 'BAD_UPSTREAM_PAYLOAD' });
  }
  return parsed;
}

function pickSourceLabel(sources) {
  const ok = sources.filter((s) => s.ok && s.normalized?.ip);
  if (ok.length === 0) return null;
  // prefer ipwho (richer) then ip-api
  return ok.find((s) => s.id === 'ipwho')?.normalized ?? ok[0].normalized;
}

function normalizeIpwho(payload) {
  if (!isPlainObject(payload)) throw new AppError('ipwho.is payload was not an object.', { status: 502, code: 'BAD_UPSTREAM_PAYLOAD' });
  if (payload.success !== true) {
    const message = safeString(payload.message, 120) || 'ipwho.is reported failure';
    throw new AppError(message, { status: 502, code: 'UPSTREAM_ERROR' });
  }
  const ip = normalizeIp(payload.ip);
  if (!ip) throw new AppError('ipwho.is did not return a valid IP.', { status: 502, code: 'BAD_UPSTREAM_PAYLOAD' });
  const conn = isPlainObject(payload.connection) ? payload.connection : {};
  const tz = isPlainObject(payload.timezone) ? payload.timezone : {};
  const flag = isPlainObject(payload.flag) ? payload.flag : {};
  return {
    source: 'ipwho',
    ip,
    countryName: safeString(payload.country, 80),
    countryCode: safeString(payload.country_code, 8)?.toUpperCase() ?? null,
    region: safeString(payload.region, 80),
    city: safeString(payload.city, 80),
    latitude: safeNumber(payload.latitude),
    longitude: safeNumber(payload.longitude),
    asn: normalizeAsn(conn.asn),
    org: safeString(conn.org, 120),
    isp: safeString(conn.isp, 120),
    domain: safeString(conn.domain, 120),
    connectionType: normalizeConnectionType(conn.type),
    timezone: safeString(tz.id, 64),
    timezoneAbbr: safeString(tz.abbr, 16),
    timezoneUtc: safeString(tz.utc, 16),
    flag: safeString(flag.emoji, 8),
    rawFlags: {},
  };
}

function normalizeIpApi(payload) {
  if (!isPlainObject(payload)) throw new AppError('ip-api payload was not an object.', { status: 502, code: 'BAD_UPSTREAM_PAYLOAD' });
  if (payload.status !== 'success') {
    const message = safeString(payload.message, 120) || 'ip-api reported failure';
    throw new AppError(message, { status: 502, code: 'UPSTREAM_ERROR' });
  }
  const ip = normalizeIp(payload.query);
  if (!ip) throw new AppError('ip-api did not return a valid IP.', { status: 502, code: 'BAD_UPSTREAM_PAYLOAD' });
  return {
    source: 'ip-api',
    ip,
    countryName: safeString(payload.country, 80),
    countryCode: null,
    region: null,
    city: safeString(payload.city, 80),
    latitude: null,
    longitude: null,
    asn: normalizeAsn(payload.as),
    org: safeString(payload.org, 120),
    isp: safeString(payload.isp, 120),
    domain: null,
    connectionType: 'unknown',
    timezone: null,
    timezoneAbbr: null,
    timezoneUtc: null,
    flag: null,
    rawFlags: {
      proxy: safeBoolean(payload.proxy),
      hosting: safeBoolean(payload.hosting),
      mobile: safeBoolean(payload.mobile),
    },
  };
}

function gradeForScore(score) {
  if (score >= 85) return { grade: 'excellent', label: '清洁 / 优质' };
  if (score >= 65) return { grade: 'good', label: '良好' };
  if (score >= 40) return { grade: 'fair', label: '一般' };
  return { grade: 'low', label: '低纯净 / 高风险暴露' };
}

function pushReason(reasons, code, effect, text) {
  reasons.push({ code, effect, text });
}

export function assessIpPurity({ ipwho = null, ipApi = null, ip = null, ipMismatch = false } = {}) {
  const reasons = [];
  const hasAny = Boolean(ipwho) || Boolean(ipApi);
  if (!hasAny || !ip) {
    pushReason(reasons, 'NO_DATA', 0, '没有可用的出口 IP 公共信号，无法评估纯净度。');
    return { score: 0, grade: 'unknown', label: '未知', reasons, method: 'public-signals-v1' };
  }

  let score = 100;

  // Mismatch is suspicious / reduces confidence: deduct but do not merge conflicting source flags.
  if (ipMismatch) {
    score -= 15;
    pushReason(reasons, 'SOURCE_MISMATCH', -15, '双源出口 IP 或地理信息不一致，已降低置信度并避免合并风险标记。');
  }

  // Connection type from ipwho (primary structural signal)
  const connType = normalizeConnectionType(ipwho?.connection?.type ?? ipwho?.connectionType);
  if (connType === 'hosting') {
    // hosting/datacenter is the strongest public signal; do not double-count with ip-api hosting.
    score -= 35;
    pushReason(reasons, 'DATACENTER_CONNECTION', -35, '公共数据库将出口连接类型标记为机房/托管（hosting/datacenter）。');
  } else if (connType === 'business') {
    score -= 10;
    pushReason(reasons, 'BUSINESS_CONNECTION', -10, '公共数据库将出口连接类型标记为商业/企业网络。');
  } else if (connType === 'mobile') {
    score -= 10;
    pushReason(reasons, 'MOBILE_CONNECTION', -10, '公共数据库将出口连接类型标记为移动网络。');
  } else if (connType === 'unknown' && ipwho) {
    score -= 10;
    pushReason(reasons, 'UNKNOWN_CONNECTION', -10, '出口连接类型未知，缺少可验证的住宅/ISP 信号。');
  } else if (connType === 'residential') {
    pushReason(reasons, 'RESIDENTIAL_CONNECTION', 0, '出口连接类型为住宅/ISP（公共数据库信号）。');
  }

  // ip-api flags: only use when not mismatched (or when it's the only source).
  const canUseIpApiFlags = Boolean(ipApi) && (!ipMismatch || !ipwho);
  if (canUseIpApiFlags) {
    if (ipApi?.rawFlags?.proxy === true || ipApi?.proxy === true) {
      score -= 30;
      pushReason(reasons, 'PROXY_FLAG', -30, '公共数据库将该出口标记为代理（proxy）。');
    }
    // hosting from ip-api: only count if ipwho didn't already classify as hosting.
    const ipApiHosting = ipApi?.rawFlags?.hosting === true || ipApi?.hosting === true;
    if (ipApiHosting && connType !== 'hosting') {
      score -= 20;
      pushReason(reasons, 'HOSTING_FLAG', -20, '公共数据库将该出口标记为托管/机房（hosting）。');
    }
    if ((ipApi?.rawFlags?.mobile === true || ipApi?.mobile === true) && connType !== 'mobile') {
      score -= 10;
      pushReason(reasons, 'MOBILE_FLAG', -10, '公共数据库将该出口标记为移动网络。');
    }
    if (ipApi?.rawFlags?.proxy === false && ipApi?.rawFlags?.hosting === false && connType === 'residential') {
      pushReason(reasons, 'CLEAN_IPAPI_FLAGS', 0, 'ip-api 未报告 proxy/hosting 标记。');
    }
  }

  // Confidence note when only one source is available.
  const sourceCount = [ipwho, ipApi].filter(Boolean).length;
  if (sourceCount < 2 && !ipMismatch) {
    score -= 5;
    pushReason(reasons, 'SINGLE_SOURCE', -5, '仅单一数据源可用，结果置信度较低。');
  } else if (sourceCount >= 2 && !ipMismatch) {
    pushReason(reasons, 'SOURCES_AGREE', 0, '双源基础信息一致（按出口 IP 核对）。');
  }

  score = clamp(Math.round(score), 0, 100);
  const { grade, label } = gradeForScore(score);
  if (score >= 85 && !reasons.some((r) => r.effect < 0)) {
    // keep explicit clean reason for UI
  } else if (score >= 85) {
    // still excellent but had small deductions (e.g. single source)
  }
  if (!reasons.some((r) => r.effect < 0)) {
    pushReason(reasons, 'CLEAN_SIGNALS', 0, '公共数据库未见代理/机房/移动网络风险标记。');
  }

  return { score, grade, label, reasons, method: 'public-signals-v1' };
}

export function createIpIntelligence({
  fetchImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  ipwhoUrl = IPWHO_URL,
  ipApiUrl = IPAPI_URL,
} = {}) {
  const fetcher = fetchImpl ?? createProxyFetch({ timeoutMs, maxResponseBytes, allowedHosts: ['ipwho.is', 'ip-api.com'] });

  async function readSource(id, url, normalize, outerSignal) {
    const started = performance.now();
    const { signal, cleanup } = composeSignal(outerSignal, timeoutMs);
    try {
      const response = await fetcher(url, {
        method: 'GET',
        signal,
        timeoutMs,
        headers: { 'Accept': 'application/json' },
      });
      const text = await response.text();
      if (typeof text !== 'string') {
        throw new AppError(`${id} returned an unreadable payload.`, { status: 502, code: 'BAD_UPSTREAM_PAYLOAD' });
      }
      if (text.length > maxResponseBytes) {
        throw new AppError('Response body exceeded size limit.', { status: 502, code: 'RESPONSE_TOO_LARGE' });
      }
      if (!response.ok) {
        throw new AppError(`${id} returned HTTP ${response.status}.`, { status: 502, code: 'UPSTREAM_HTTP_ERROR' });
      }
      const payload = parseJsonObject(text, id);
      const normalized = normalize(payload);
      return { id, ok: true, latencyMs: Math.max(0, Math.round(performance.now() - started)), normalized };
    } catch (error) {
      return { id, ok: false, latencyMs: Math.max(0, Math.round(performance.now() - started)), error: normalizeError(error) };
    } finally {
      cleanup();
    }
  }

  return {
    async probe({ signal } = {}) {
      if (signal?.aborted) throw createAbortError();
      const [ipwhoResult, ipApiResult] = await Promise.all([
        readSource('ipwho', ipwhoUrl, normalizeIpwho, signal),
        readSource('ip-api', ipApiUrl, normalizeIpApi, signal),
      ]);

      const sources = [ipwhoResult, ipApiResult].map((s) => ({
        id: s.id,
        ok: s.ok,
        latencyMs: s.latencyMs,
        ...(s.ok ? {} : { error: s.error }),
      }));

      const ipwho = ipwhoResult.ok ? ipwhoResult.normalized : null;
      const ipApi = ipApiResult.ok ? ipApiResult.normalized : null;
      const usable = [ipwho, ipApi].filter(Boolean);

      if (usable.length === 0) {
        return {
          ok: false,
          checkedAt: new Date().toISOString(),
          error: { code: 'IP_PROBE_FAILED', message: '所有出口 IP 探测源均失败。' },
          sources,
        };
      }

      const primary = ipwho ?? ipApi;
      const secondary = ipwho && ipApi ? ipApi : null;
      const mismatch = Boolean(secondary && primary.ip !== secondary.ip);

      // Only merge fields when IPs agree. If mismatch, stick to primary (ipwho preferred) and report mismatch.
      const mergedCountryName = primary.countryName ?? secondary?.countryName ?? null;
      const mergedCountryCode = primary.countryCode ?? secondary?.countryCode ?? null;
      const mergedCity = primary.city ?? (!mismatch ? secondary?.city : null) ?? null;
      const mergedRegion = primary.region ?? (!mismatch ? secondary?.region : null) ?? null;
      const mergedAsn = primary.asn ?? (!mismatch ? secondary?.asn : null) ?? null;
      const mergedOrg = primary.org ?? (!mismatch ? secondary?.org : null) ?? null;
      const mergedIsp = primary.isp ?? (!mismatch ? secondary?.isp : null) ?? null;
      const mergedDomain = primary.domain ?? (!mismatch ? secondary?.domain : null) ?? null;

      // flags: only merge when IPs agree.
      const flags = {
        proxy: mismatch ? (primary.rawFlags?.proxy ?? null) : (ipApi?.rawFlags?.proxy ?? primary.rawFlags?.proxy ?? null),
        hosting: mismatch ? (primary.rawFlags?.hosting ?? (primary.connectionType === 'hosting' ? true : null)) : (ipApi?.rawFlags?.hosting ?? (primary.connectionType === 'hosting' ? true : null)),
        mobile: mismatch ? (primary.rawFlags?.mobile ?? (primary.connectionType === 'mobile' ? true : null)) : (ipApi?.rawFlags?.mobile ?? (primary.connectionType === 'mobile' ? true : null)),
      };

      const purity = assessIpPurity({
        ipwho: ipwho ? { ...ipwho, connection: { type: ipwho.connectionType } } : null,
        ipApi: (!mismatch ? ipApi : (ipwho ? null : ipApi)),
        ip: primary.ip,
        ipMismatch: mismatch,
      });

      return {
        ok: true,
        checkedAt: new Date().toISOString(),
        ip: primary.ip,
        country: {
          code: mergedCountryCode,
          name: mergedCountryName,
          flag: primary.flag ?? secondary?.flag ?? null,
        },
        city: mergedCity,
        region: mergedRegion,
        asn: mergedAsn,
        org: mergedOrg,
        isp: mergedIsp,
        domain: mergedDomain,
        connectionType: primary.connectionType ?? 'unknown',
        timezone: primary.timezone ?? secondary?.timezone ?? null,
        coordinates: (primary.latitude != null && primary.longitude != null)
          ? { latitude: primary.latitude, longitude: primary.longitude }
          : null,
        flags,
        purity,
        mismatch,
        sources,
      };
    },
  };
}

const SERVICE_STATUS = Object.freeze({
  REACHABLE: 'reachable',
  RESTRICTED: 'restricted',
  UNREACHABLE: 'unreachable',
  INDETERMINATE: 'indeterminate',
});

function normalizeStatus(value) {
  const v = safeString(value, 32)?.toLowerCase();
  if (v === SERVICE_STATUS.REACHABLE) return SERVICE_STATUS.REACHABLE;
  if (v === SERVICE_STATUS.RESTRICTED) return SERVICE_STATUS.RESTRICTED;
  if (v === SERVICE_STATUS.UNREACHABLE) return SERVICE_STATUS.UNREACHABLE;
  return SERVICE_STATUS.INDETERMINATE;
}

function isRedirect(status) {
  return status >= 300 && status < 400;
}

function looksLikeChallenge(text, headers) {
  const sample = String(text || '').slice(0, 4096).toLowerCase();
  const server = String(headers?.get?.('server') || headers?.server || '').toLowerCase();
  if (!sample) return false;
  const markers = [
    'cf-challenge',
    'just a moment',
    'attention required',
    'enable javascript and cookies',
    'captcha',
    'verify you are human',
    '/_guard/',
    'security check',
  ];
  if (markers.some((m) => sample.includes(m))) return true;
  if (server.includes('cloudflare') && sample.includes('challenge')) return true;
  return false;
}

function defaultClassify({ response, error, target, textSample }) {
  if (error) {
    return {
      status: SERVICE_STATUS.UNREACHABLE,
      regionNote: '网络请求失败（可能是代理链路、DNS、连接或超时问题）。',
      error: normalizeError(error),
    };
  }
  const status = response?.status ?? 0;
  const headers = response?.headers;
  const restrictedStatuses = Array.isArray(target?.restrictedStatuses) ? target.restrictedStatuses : [401, 403, 451];
  const authStatuses = Array.isArray(target?.authStatuses) ? target.authStatuses : [401];
  const rateLimitStatuses = Array.isArray(target?.rateLimitStatuses) ? target.rateLimitStatuses : [429];
  const challengeAsIndeterminate = target?.challengeAsIndeterminate !== false;

  if (status >= 200 && status < 400) {
    if (challengeAsIndeterminate && looksLikeChallenge(textSample, headers)) {
      return {
        status: SERVICE_STATUS.INDETERMINATE,
        regionNote: target?.challengeNote || '已连接但返回了挑战/验证页面，无法确认服务可用性。',
      };
    }
    return {
      status: SERVICE_STATUS.REACHABLE,
      regionNote: target?.reachableNote || '目标可达（HTTP 响应正常）。',
    };
  }

  if (restrictedStatuses.includes(status)) {
    // 401 can mean login required; 403/451 may be region/policy restriction. Keep note explicit.
    if (authStatuses.includes(status)) {
      return {
        status: SERVICE_STATUS.INDETERMINATE,
        regionNote: target?.authNote || '服务已响应但需要登录/鉴权，不能据此判断地区可用性。',
      };
    }
    return {
      status: SERVICE_STATUS.RESTRICTED,
      regionNote: target?.restrictedNote || '服务已响应但返回限制状态（可能是地区/策略限制）。',
    };
  }

  if (rateLimitStatuses.includes(status)) {
    return {
      status: SERVICE_STATUS.INDETERMINATE,
      regionNote: target?.rateLimitNote || '服务已响应但被限流（429），本次结果不确定。',
    };
  }

  if (status >= 500 && status <= 599) {
    return {
      status: SERVICE_STATUS.INDETERMINATE,
      regionNote: target?.serverErrorNote || '服务返回服务器错误，暂时无法判定可达性。',
    };
  }

  if (status >= 400 && status < 500) {
    return {
      status: SERVICE_STATUS.INDETERMINATE,
      regionNote: target?.clientErrorNote || `服务返回 HTTP ${status}，结果不确定。`,
    };
  }

  return {
    status: SERVICE_STATUS.INDETERMINATE,
    regionNote: '收到非预期响应，结果不确定。',
  };
}

function normalizeTarget(target) {
  if (!isPlainObject(target)) throw new Error('service target must be an object');
  const id = safeString(target.id, 64);
  const name = safeString(target.name, 80);
  const url = safeString(target.url, 2048);
  const category = target.category === 'domestic' ? 'domestic' : target.category === 'international' ? 'international' : null;
  if (!id || !name || !url || !category) throw new Error('invalid service target');
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error(`invalid target url: ${id}`); }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error(`unsupported target protocol: ${id}`);
  const method = (safeString(target.method, 10) || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') throw new Error(`unsupported target method: ${id}`);
  return {
    id,
    name,
    category,
    url: parsed.toString(),
    host: parsed.hostname,
    method,
    timeoutMs: toInt(target.timeoutMs) ?? undefined,
    headers: isPlainObject(target.headers) ? { ...target.headers } : undefined,
    reachableNote: safeString(target.reachableNote, 200) ?? undefined,
    restrictedNote: safeString(target.restrictedNote, 200) ?? undefined,
    authNote: safeString(target.authNote, 200) ?? undefined,
    rateLimitNote: safeString(target.rateLimitNote, 200) ?? undefined,
    challengeNote: safeString(target.challengeNote, 200) ?? undefined,
    serverErrorNote: safeString(target.serverErrorNote, 200) ?? undefined,
    clientErrorNote: safeString(target.clientErrorNote, 200) ?? undefined,
    restrictedStatuses: Array.isArray(target.restrictedStatuses) ? target.restrictedStatuses.filter((n) => Number.isInteger(n)) : undefined,
    authStatuses: Array.isArray(target.authStatuses) ? target.authStatuses.filter((n) => Number.isInteger(n)) : undefined,
    rateLimitStatuses: Array.isArray(target.rateLimitStatuses) ? target.rateLimitStatuses.filter((n) => Number.isInteger(n)) : undefined,
    challengeAsIndeterminate: target.challengeAsIndeterminate,
    classify: typeof target.classify === 'function' ? target.classify : undefined,
  };
}

export const DEFAULT_SERVICE_TARGETS = Object.freeze([
  Object.freeze({
    id: 'bilibili',
    name: '哔哩哔哩 (Bilibili)',
    category: 'domestic',
    url: 'https://www.bilibili.com/',
    method: 'GET',
    reachableNote: 'Bilibili 首页可达。',
    restrictedNote: 'Bilibili 返回限制状态，可能存在地区/网络策略限制。',
    challengeNote: 'Bilibili 返回了验证/风控页面，连接可达但可用性不确定。',
  }),
  Object.freeze({
    id: 'douyin',
    name: '抖音 (Douyin)',
    category: 'domestic',
    url: 'https://www.douyin.com/',
    method: 'GET',
    reachableNote: '抖音首页可达。',
    restrictedNote: '抖音返回限制状态，可能存在地区/网络策略限制。',
    challengeNote: '抖音返回了验证页面，连接可达但可用性不确定。',
  }),
  Object.freeze({
    id: 'xiaohongshu',
    name: '小红书 (Xiaohongshu)',
    category: 'domestic',
    url: 'https://www.xiaohongshu.com/explore',
    method: 'GET',
    reachableNote: '小红书页面可达。',
    restrictedNote: '小红书返回限制状态，可能存在地区/网络策略限制。',
    challengeNote: '小红书返回了验证/风控页面，连接可达但可用性不确定。',
  }),
  Object.freeze({
    id: 'taobao',
    name: '淘宝 (Taobao)',
    category: 'domestic',
    url: 'https://www.taobao.com/',
    method: 'GET',
    reachableNote: '淘宝首页可达。',
    restrictedNote: '淘宝返回限制状态，可能存在地区/网络策略限制。',
    challengeNote: '淘宝返回了验证页面，连接可达但可用性不确定。',
  }),
  Object.freeze({
    id: 'jd',
    name: '京东 (JD)',
    category: 'domestic',
    url: 'https://www.jd.com/',
    method: 'GET',
    reachableNote: '京东首页可达。',
    restrictedNote: '京东返回限制状态，可能存在地区/网络策略限制。',
    challengeNote: '京东返回了验证页面，连接可达但可用性不确定。',
  }),
  Object.freeze({
    id: 'netease-music',
    name: '网易云音乐 (NetEase Music)',
    category: 'domestic',
    url: 'https://music.163.com/',
    method: 'GET',
    reachableNote: '网易云音乐首页可达。',
    restrictedNote: '网易云音乐返回限制状态，可能存在地区/网络策略限制。',
  }),
  Object.freeze({
    id: 'zhihu',
    name: '知乎 (Zhihu)',
    category: 'domestic',
    url: 'https://www.zhihu.com/',
    method: 'GET',
    reachableNote: '知乎首页可达。',
    restrictedNote: '知乎返回限制状态，可能存在地区/网络策略限制。',
    challengeNote: '知乎返回了验证/风控页面，连接可达但可用性不确定。',
  }),
  Object.freeze({
    id: 'baidu',
    name: '百度 (Baidu)',
    category: 'domestic',
    url: 'https://www.baidu.com/',
    method: 'GET',
    reachableNote: '百度首页可达。',
    restrictedNote: '百度返回限制状态，可能存在地区/网络策略限制。',
    challengeNote: '百度返回了验证页面，连接可达但可用性不确定。',
  }),
  Object.freeze({
    id: 'github',
    name: 'GitHub',
    category: 'international',
    url: 'https://github.com/robots.txt',
    method: 'GET',
    reachableNote: 'GitHub 可达（robots.txt 响应正常）。',
    restrictedNote: 'GitHub 返回限制状态，可能存在网络策略限制。',
  }),
  Object.freeze({
    id: 'google',
    name: 'Google',
    category: 'international',
    url: 'https://www.gstatic.com/generate_204',
    method: 'GET',
    reachableNote: 'Google generate_204 可达。',
    restrictedNote: 'Google 返回限制状态，可能存在网络策略限制。',
  }),
  Object.freeze({
    id: 'youtube',
    name: 'YouTube',
    category: 'international',
    url: 'https://www.youtube.com/robots.txt',
    method: 'GET',
    reachableNote: 'YouTube 可达（robots.txt 响应正常）。',
    restrictedNote: 'YouTube 返回限制状态，可能存在地区/网络策略限制。',
  }),
  Object.freeze({
    id: 'chatgpt',
    name: 'ChatGPT',
    category: 'international',
    url: 'https://chatgpt.com/cdn-cgi/trace',
    method: 'GET',
    reachableNote: 'ChatGPT trace 端点可达（不代表账号/功能可用）。',
    restrictedNote: 'ChatGPT 返回限制状态，可能存在地区/网络策略限制。',
    challengeNote: 'ChatGPT 返回了 Cloudflare 挑战页面，连接可达但可用性不确定。',
  }),
  Object.freeze({
    id: 'claude',
    name: 'Claude',
    category: 'international',
    url: 'https://claude.ai/robots.txt',
    method: 'GET',
    reachableNote: 'Claude 站点可达（robots.txt 响应正常）。',
    restrictedNote: 'Claude 返回限制状态，可能存在地区/网络策略限制。',
    challengeNote: 'Claude 返回了挑战页面，连接可达但可用性不确定。',
  }),
  Object.freeze({
    id: 'netflix',
    name: 'Netflix',
    category: 'international',
    url: 'https://www.netflix.com/',
    method: 'GET',
    reachableNote: 'Netflix 首页可达（不代表版权/账号解锁）。',
    restrictedNote: 'Netflix 返回限制状态，可能存在地区/网络策略限制（不代表账号状态）。',
  }),
  Object.freeze({
    id: 'disney-plus',
    name: 'Disney+',
    category: 'international',
    url: 'https://www.disneyplus.com/',
    method: 'GET',
    reachableNote: 'Disney+ 首页可达（不代表版权/账号解锁）。',
    restrictedNote: 'Disney+ 返回限制状态，可能存在地区/网络策略限制（不代表账号状态）。',
  }),
  Object.freeze({
    id: 'spotify',
    name: 'Spotify',
    category: 'international',
    url: 'https://open.spotify.com/',
    method: 'GET',
    reachableNote: 'Spotify Web 首页可达（不代表账号/版权解锁）。',
    restrictedNote: 'Spotify 返回限制状态，可能存在地区/网络策略限制。',
  }),
]);

function freezeTargets(targets) {
  return Object.freeze(targets.map((t) => Object.freeze({ ...t })));
}

const FROZEN_DEFAULT_TARGETS = freezeTargets(DEFAULT_SERVICE_TARGETS.map((t) => ({ ...t })));

export function getDefaultServiceTargets() {
  // Return a shallow copy so callers cannot mutate frozen defaults.
  return FROZEN_DEFAULT_TARGETS.map((t) => ({ ...t }));
}

async function readLimitedTextFromResponse(response, maxBytes) {
  // Supports both our proxyFetch response-like and generic fetch responses.
  if (!response) return '';
  const limit = toInt(maxBytes) ?? 64 * 1024;
  // If it already has text(), read but cap.
  if (typeof response.text === 'function') {
    const text = await response.text();
    if (typeof text !== 'string') return '';
    return text.length > limit ? text.slice(0, limit) : text;
  }
  return '';
}

function withTimeoutSignal(signal, timeoutMs) {
  return composeSignal(signal, timeoutMs);
}

export async function probeServices({
  fetchImpl,
  targets = FROZEN_DEFAULT_TARGETS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  concurrency = DEFAULT_CONCURRENCY,
  overallTimeoutMs = DEFAULT_OVERALL_TIMEOUT_MS,
  maxResponseBytes = 64 * 1024,
  signal,
} = {}) {
  const fetcher = fetchImpl ?? createProxyFetch({
    timeoutMs,
    maxResponseBytes: Math.max(DEFAULT_MAX_RESPONSE_BYTES, maxResponseBytes),
    allowedHosts: null, // targets are validated below; allow their hosts only
  });

  const list = (Array.isArray(targets) ? targets : getDefaultServiceTargets()).map(normalizeTarget);
  if (list.length === 0) {
    return { ok: true, checkedAt: new Date().toISOString(), results: [], summary: { reachable: 0, restricted: 0, unreachable: 0, indeterminate: 0 } };
  }

  const allowed = new Set(list.map((t) => new URL(t.url).hostname.toLowerCase()));
  // If the caller passed a custom fetchImpl (tests) we don't enforce host allowlist here.
  // For real proxyFetch, enforce by wrapping.
  const safeFetch = fetchImpl
    ? fetcher
    : (url, options = {}) => {
        const verdict = isAllowedTarget(url, allowed);
        if (!verdict.ok) throw new AppError(`Target not allowed: ${verdict.reason}`, { status: 400, code: 'TARGET_NOT_ALLOWED' });
        return fetcher(url, options);
      };

  const limit = clamp(toInt(concurrency) ?? DEFAULT_CONCURRENCY, 1, 8);
  const overall = clamp(toInt(overallTimeoutMs) ?? DEFAULT_OVERALL_TIMEOUT_MS, 1000, 120000);
  const perTargetTimeout = clamp(toInt(timeoutMs) ?? DEFAULT_TIMEOUT_MS, 500, 30000);
  const startedAt = Date.now();
  const overallController = withTimeoutSignal(signal, overall);

  const results = new Array(list.length);
  let cursor = 0;

  async function runOne(index) {
    const target = list[index];
    const targetStarted = performance.now();
    const targetTimeout = clamp(toInt(target.timeoutMs) ?? perTargetTimeout, 500, 30000);
    const { signal: targetSignal, cleanup } = withTimeoutSignal(overallController.signal, targetTimeout);
    try {
      const response = await safeFetch(target.url, {
        method: target.method || 'GET',
        headers: {
          'Accept': 'text/html,application/json;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.7',
          ...(target.headers || {}),
        },
        signal: targetSignal,
        timeoutMs: targetTimeout,
      });

      // Read small sample for challenge detection; do not keep full body.
      let textSample = '';
      try {
        textSample = await readLimitedTextFromResponse(response, maxResponseBytes);
      } catch {
        textSample = '';
      }

      const classified = (target.classify ?? defaultClassify)({
        response,
        error: null,
        target,
        textSample,
        headers: response?.headers,
      });

      return {
        id: target.id,
        name: target.name,
        category: target.category,
        url: target.url,
        targetHost: target.host,
        status: normalizeStatus(classified.status),
        httpStatus: typeof response?.status === 'number' ? response.status : null,
        latencyMs: Math.max(0, Math.round(performance.now() - targetStarted)),
        regionNote: safeString(classified.regionNote, 200) || null,
        checkedAt: new Date().toISOString(),
        ...(classified.error ? { error: safeString(classified.error, 200) } : {}),
      };
    } catch (error) {
      const isAbort = error?.name === 'AbortError' || overallController.signal.aborted;
      const classified = (target.classify ?? defaultClassify)({
        response: null,
        error,
        target,
        textSample: '',
      });
      const status = isAbort && Date.now() - startedAt >= overall - 10
        ? SERVICE_STATUS.UNREACHABLE
        : normalizeStatus(classified.status);
      return {
        id: target.id,
        name: target.name,
        category: target.category,
        url: target.url,
        targetHost: target.host,
        status,
        httpStatus: null,
        latencyMs: Math.max(0, Math.round(performance.now() - targetStarted)),
        regionNote: safeString(classified.regionNote, 200) || (isAbort ? '请求超时，目标未在限定时间内响应。' : '网络请求失败。'),
        checkedAt: new Date().toISOString(),
        error: safeString(classified.error ?? normalizeError(error), 200),
      };
    } finally {
      cleanup();
    }
  }

  async function worker() {
    while (true) {
      if (overallController.signal.aborted) return;
      const index = cursor++;
      if (index >= list.length) return;
      results[index] = await runOne(index);
    }
  }

  try {
    const workers = Array.from({ length: Math.min(limit, list.length) }, () => worker());
    await Promise.all(workers);
  } finally {
    overallController.cleanup();
  }

  // Fill any holes (shouldn't happen) as indeterminate.
  for (let i = 0; i < results.length; i += 1) {
    if (!results[i]) {
      const target = list[i];
      results[i] = {
        id: target.id,
        name: target.name,
        category: target.category,
        url: target.url,
        targetHost: target.host,
        status: SERVICE_STATUS.INDETERMINATE,
        httpStatus: null,
        latencyMs: null,
        regionNote: '未执行该检测项。',
        checkedAt: new Date().toISOString(),
      };
    }
  }

  const summary = results.reduce((acc, r) => {
    const key = normalizeStatus(r.status);
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, { reachable: 0, restricted: 0, unreachable: 0, indeterminate: 0 });

  return {
    ok: true,
    checkedAt: new Date().toISOString(),
    timeoutMs: perTargetTimeout,
    concurrency: Math.min(limit, list.length),
    results,
    summary,
  };
}

export class ServiceReachability {
  constructor(options = {}) {
    this.options = { ...options };
  }

  async probe(options = {}) {
    return probeServices({ ...this.options, ...options });
  }

  getDefaultTargets() {
    return getDefaultServiceTargets();
  }
}

export function createServiceReachability(options = {}) {
  return new ServiceReachability(options);
}

