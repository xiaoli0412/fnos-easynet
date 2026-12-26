import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError, CoreError } from './errors.js';

const SESSION_COOKIE = 'easynet_session';
const MAX_BODY_BYTES = 16 * 1024;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
};

function parseCookies(header) {
  const cookies = {};
  for (const piece of String(header || '').split(';')) {
    const index = piece.indexOf('=');
    if (index < 0) continue;
    const key = piece.slice(0, index).trim();
    const raw = piece.slice(index + 1).trim();
    if (!key) continue;
    try { cookies[key] = decodeURIComponent(raw); } catch { cookies[key] = raw; }
  }
  return cookies;
}

function applySecurityHeaders(res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
}

function sendJson(res, status, value, headers = {}) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  applySecurityHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

async function readJson(req) {
  const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new AppError('请求格式不受支持，请刷新页面后重试。', { status: 415, code: 'JSON_REQUIRED' });
  }
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MAX_BODY_BYTES) {
    throw new AppError('提交的内容过长。', { status: 413, code: 'BODY_TOO_LARGE' });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new AppError('提交的内容过长。', { status: 413, code: 'BODY_TOO_LARGE' });
    }
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed;
  } catch {
    throw new AppError('提交的数据格式不正确，请刷新页面后重试。', { status: 400, code: 'INVALID_JSON' });
  }
}

function assertSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return;
  let host;
  try { host = new URL(origin).host; } catch { host = null; }
  if (!host || host !== req.headers.host) {
    throw new AppError('请求来源与当前站点不一致，请刷新页面后重试。', { status: 403, code: 'ORIGIN_MISMATCH' });
  }
}

export function createRequestHandler({
  webRoot,
  passwordStore,
  service,
  trafficHub,
  diagnostics = null,
  sessionSecret = randomBytes(32),
  logger = console,
}) {
  if (typeof passwordStore?.verify !== 'function' || typeof passwordStore?.changePassword !== 'function') {
    throw new Error('passwordStore is required');
  }
  if (typeof service !== 'object' || typeof trafficHub !== 'object') throw new Error('service and trafficHub are required');
  const sessionToken = (revision) => `v2.${revision}.${createHmac('sha256', sessionSecret)
    .update(`easynet-session-v2:${revision}`)
    .digest(['base', '64url'].join(''))}`;
  const loginFailures = new Map();

  const isAuthenticated = (req) => {
    const supplied = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!supplied) return false;
    const parts = supplied.split('.');
    if (parts.length !== 3 || parts[0] !== 'v2' || !/^\d+$/.test(parts[1])) return false;
    if (Number(parts[1]) !== passwordStore.revision) return false;
    const expected = Buffer.from(sessionToken(passwordStore.revision), 'utf8');
    const actual = Buffer.from(supplied, 'utf8');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  };

  const cookieHeader = (req, value, maxAge) => {
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    return `${SESSION_COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
  };

  const recordFailure = (key) => {
    const now = Date.now();
    const entry = loginFailures.get(key);
    if (!entry || entry.resetAt <= now) {
      loginFailures.set(key, { count: 1, resetAt: now + 5 * 60 * 1000 });
      return;
    }
    entry.count += 1;
  };
  const isRateLimited = (key) => {
    const now = Date.now();
    const entry = loginFailures.get(key);
    if (!entry) return false;
    if (entry.resetAt <= now) {
      loginFailures.delete(key);
      return false;
    }
    return entry.count >= 8;
  };

  const handleApi = async (req, res, pathname) => {
    const method = req.method;
    if (pathname === '/api/health' && method === 'GET') {
      return sendJson(res, 200, { ok: true, service: 'easynet' });
    }
    if (pathname === '/api/auth/login' && method === 'POST') {
      assertSameOrigin(req);
      const key = req.socket.remoteAddress || 'unknown';
      if (isRateLimited(key)) {
        throw new AppError('尝试次数过多，请稍等几分钟再试。', { status: 429, code: 'LOGIN_RATE_LIMIT' });
      }
      const body = await readJson(req);
      const candidate = typeof body.password === 'string' ? body.password.slice(0, 2048) : '';
      const matches = passwordStore.verify(candidate);
      if (typeof body.password !== 'string' || !matches) {
        recordFailure(key);
        throw new AppError('管理密码不正确，请重新输入。', { status: 401, code: 'BAD_PASSWORD' });
      }
      loginFailures.delete(key);
      await new Promise((resolve) => setTimeout(resolve, 120));
      return sendJson(res, 200, { authenticated: true, mustChangePassword: passwordStore.mustChangePassword }, {
        'Set-Cookie': cookieHeader(req, sessionToken(passwordStore.revision), 2592000),
      });
    }
    if (pathname === '/api/auth/status' && method === 'GET') {
      const authenticated = isAuthenticated(req);
      return sendJson(res, 200, {
        authenticated,
        mustChangePassword: authenticated ? passwordStore.mustChangePassword : false,
      });
    }
    if (pathname === '/api/auth/logout' && method === 'POST') {
      assertSameOrigin(req);
      await readJson(req);
      return sendJson(res, 200, { authenticated: false }, { 'Set-Cookie': cookieHeader(req, '', 0) });
    }

    if (!isAuthenticated(req)) {
      throw new AppError('登录状态已失效，请重新输入管理密码。', { status: 401, code: 'AUTH_REQUIRED' });
    }

    if (pathname === '/api/auth/password' && method === 'POST') {
      assertSameOrigin(req);
      const key = req.socket.remoteAddress || 'unknown';
      if (isRateLimited(key)) {
        throw new AppError('尝试次数过多，请稍等几分钟再试。', { status: 429, code: 'LOGIN_RATE_LIMIT' });
      }
      const body = await readJson(req);
      const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword.slice(0, 2048) : '';
      const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
      try {
        await passwordStore.changePassword(currentPassword, newPassword);
      } catch (error) {
        if (error instanceof AppError && error.code === 'INVALID_CURRENT_PASSWORD') recordFailure(key);
        throw error;
      }
      loginFailures.delete(key);
      return sendJson(res, 200, { authenticated: true, mustChangePassword: false }, {
        'Set-Cookie': cookieHeader(req, sessionToken(passwordStore.revision), 2592000),
      });
    }

    if (passwordStore.mustChangePassword) {
      throw new AppError('首次登录需先修改初始密码。', { status: 403, code: 'PASSWORD_CHANGE_REQUIRED' });
    }

    if (method === 'GET' && pathname === '/api/summary') {
      return sendJson(res, 200, await service.getSummary());
    }
    if (method === 'GET' && pathname === '/api/nodes') {
      return sendJson(res, 200, await service.getNodes());
    }
    if (method === 'GET' && pathname === '/api/groups') {
      return sendJson(res, 200, await service.getGroups());
    }
    if (method === 'GET' && pathname === '/api/events') {
      // SSE is handled outside the JSON response helpers; the authenticated session uses the same cookie.
      trafficHub.attach(req, res);
      return undefined;
    }
    if (method === 'POST') {
      assertSameOrigin(req);
      if (pathname === '/api/mode') {
        const body = await readJson(req);
        return sendJson(res, 200, await service.setMode(body.mode));
      }
      if (pathname === '/api/proxy/select') {
        const body = await readJson(req);
        return sendJson(res, 200, await service.selectNode(body.name, body.group));
      }
      if (pathname === '/api/nodes/delay') {
        const body = await readJson(req);
        return sendJson(res, 200, await service.testDelay(body.name, { all: body.all === true }));
      }
      if (pathname === '/api/diagnostics/ip') {
        if (!diagnostics || typeof diagnostics.probeIp !== 'function') {
          throw new AppError('诊断服务未启用。', { status: 501, code: 'DIAGNOSTICS_UNAVAILABLE' });
        }
        await readJson(req);
        return sendJson(res, 200, await diagnostics.probeIp());
      }
      if (pathname === '/api/diagnostics/services') {
        if (!diagnostics || typeof diagnostics.probeServices !== 'function') {
          throw new AppError('诊断服务未启用。', { status: 501, code: 'DIAGNOSTICS_UNAVAILABLE' });
        }
        await readJson(req);
        return sendJson(res, 200, await diagnostics.probeServices());
      }
      if (pathname === '/api/subscriptions') {
        const body = await readJson(req);
        return sendJson(res, 201, await service.addSubscription({ url: body.url, name: body.name }));
      }
      const refresh = /^\/api\/subscriptions\/([^/]+)\/refresh$/.exec(pathname);
      if (refresh) {
        await readJson(req);
        let id;
        try { id = decodeURIComponent(refresh[1]); } catch { id = refresh[1]; }
        return sendJson(res, 200, await service.refreshSubscription(id));
      }
      const activate = /^\/api\/subscriptions\/([^/]+)\/activate$/.exec(pathname);
      if (activate) {
        await readJson(req);
        let id;
        try { id = decodeURIComponent(activate[1]); } catch { id = activate[1]; }
        return sendJson(res, 200, await service.activateSubscription(id));
      }
    }
    if (method === 'DELETE') {
      const match = /^\/api\/subscriptions\/([^/]+)$/.exec(pathname);
      if (match) {
        assertSameOrigin(req);
        let id;
        try { id = decodeURIComponent(match[1]); } catch { id = match[1]; }
        return sendJson(res, 200, await service.deleteSubscription(id));
      }
    }
    throw new AppError('接口不存在。', { status: 404, code: 'NOT_FOUND' });
  };

  const serveStatic = async (req, res, pathname) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      throw new AppError('请求方法不受支持。', { status: 405, code: 'METHOD_NOT_ALLOWED' });
    }
    const isPage = pathname === '/' || ['/nodes', '/subscriptions', '/diagnostics', '/settings'].includes(pathname);
    if (isPage) {
      const filePath = path.join(webRoot, 'index.html');
      const body = await fs.readFile(filePath);
      applySecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': MIME['.html'],
        'Content-Length': body.length,
        'Cache-Control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    let decoded;
    try { decoded = decodeURIComponent(pathname); } catch { throw new AppError('路径格式不正确。', { status: 400, code: 'BAD_PATH' }); }
    const relative = decoded.endsWith('/') ? `${decoded}index.html` : decoded;
    const filePath = path.resolve(webRoot, `.${relative}`);
    const rootPrefix = `${path.resolve(webRoot)}${path.sep}`;
    if (!filePath.startsWith(rootPrefix) || decoded.includes('\0') || relative.split('/').some((part) => part.startsWith('.'))) {
      throw new AppError('页面不存在。', { status: 404, code: 'NOT_FOUND' });
    }
    let stat;
    try { stat = await fs.stat(filePath); } catch { stat = null; }
    if (!stat || !stat.isFile()) {
      if (path.extname(decoded) === '') {
        const body = await fs.readFile(path.join(webRoot, 'index.html'));
        applySecurityHeaders(res);
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Content-Length': body.length, 'Cache-Control': 'no-cache' });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
      throw new AppError('资源不存在。', { status: 404, code: 'NOT_FOUND' });
    }
    const extension = path.extname(filePath).toLowerCase();
    if (!MIME[extension]) throw new AppError('资源类型不受支持。', { status: 404, code: 'NOT_FOUND' });
    const body = await fs.readFile(filePath);
    applySecurityHeaders(res);
    const cache = extension === '.woff2' || extension === '.woff' || extension === '.png' || extension === '.webp'
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
    res.writeHead(200, {
      'Content-Type': MIME[extension],
      'Content-Length': body.length,
      'Cache-Control': cache,
      ...(extension === '.html' ? { 'X-Frame-Options': 'DENY' } : {}),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  };

  return async (req, res) => {
    const started = Date.now();
    let pathname = '/';
    try {
      const parsed = new URL(req.url || '/', 'http://localhost');
      pathname = parsed.pathname;
    } catch {
      sendJson(res, 400, { error: { code: 'BAD_REQUEST', message: '请求地址格式不正确。' } });
      return;
    }
    res.on('finish', () => {
      logger.info?.(`[http] ${req.method} ${pathname} ${res.statusCode} ${Date.now() - started}ms`);
    });
    try {
      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, pathname);
      } else {
        await serveStatic(req, res, pathname);
      }
    } catch (error) {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      if (error instanceof AppError) {
        sendJson(res, error.status, { error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } });
      } else if (error instanceof CoreError) {
        sendJson(res, 502, {
          error: {
            code: 'CORE_UNAVAILABLE',
            message: error.status === 401 ? '代理核心的认证没有通过，请检查内部密钥配置。' : 'mihomo 核心暂时没有响应，请稍后重试。',
          },
        });
      } else {
        logger.error?.(`[http] ${req.method} ${pathname} failed unexpectedly`);
        sendJson(res, 500, { error: { code: 'INTERNAL_ERROR', message: '服务暂时出现异常，请稍后再试。' } });
      }
    }
  };
}
