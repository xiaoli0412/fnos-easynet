import { CoreError } from './errors.js';

/**
 * Thin, dependency-free client for the mihomo external controller.
 * The controller is bound to loopback and every request carries its bearer secret.
 */
export class MihomoClient {
  constructor({ baseUrl, secret = '', fetchImpl = globalThis.fetch, defaultTimeoutMs = 8000 }) {
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.secret = secret;
    this.fetchImpl = fetchImpl;
    this.defaultTimeoutMs = defaultTimeoutMs;
  }

  async request(endpoint, { method = 'GET', body, timeoutMs = this.defaultTimeoutMs } = {}) {
    const headers = {};
    if (this.secret) headers.Authorization = `Bearer ${this.secret}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${endpoint}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      throw new CoreError('mihomo 核心暂时没有响应。', { code: 'CORE_UNAVAILABLE', cause });
    }

    const text = await response.text();
    if (!response.ok) {
      throw new CoreError(`mihomo 返回 HTTP ${response.status}。`, { status: response.status, code: 'CORE_HTTP_ERROR' });
    }
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (cause) {
      throw new CoreError('mihomo 返回了无法解析的响应。', { code: 'CORE_BAD_RESPONSE', cause });
    }
  }

  getVersion() {
    return this.request('/version', { timeoutMs: 3000 });
  }

  getConfigs() {
    return this.request('/configs');
  }

  getProxies() {
    return this.request('/proxies');
  }

  getProviders() {
    return this.request('/providers/proxies');
  }

  async updateProvider(id, timeoutMs = 20000) {
    return this.request(`/providers/proxies/${encodeURIComponent(id)}`, { method: 'PUT', body: {}, timeoutMs });
  }

  async reload(configPath, timeoutMs = 20000) {
    return this.request('/configs?force=true', { method: 'PUT', body: { path: configPath }, timeoutMs });
  }

  async selectProxy(group, name, timeoutMs = 8000) {
    return this.request(`/proxies/${encodeURIComponent(group)}`, { method: 'PUT', body: { name }, timeoutMs });
  }

  async delay(name, url, timeoutMs = 8000, providerId = null) {
    const boundedTimeout = Math.max(1000, Math.min(30000, Number(timeoutMs) || 8000));
    const query = new URLSearchParams({ url, timeout: String(boundedTimeout) });
    // mihomo 1.19.28+ keeps subscription nodes out of /proxies. A provider-owned
    // node has to be probed through its provider; /proxies/{name}/delay is 404.
    const endpoint = providerId
      ? `/providers/proxies/${encodeURIComponent(providerId)}/${encodeURIComponent(name)}/healthcheck?${query}`
      : `/proxies/${encodeURIComponent(name)}/delay?${query}`;
    const result = await this.request(endpoint, {
      timeoutMs: boundedTimeout + 2000,
    });
    if (!result || !Number.isFinite(Number(result.delay))) {
      throw new CoreError('mihomo 未返回有效的延迟数据。', { code: 'CORE_BAD_RESPONSE' });
    }
    return { delay: Math.round(Number(result.delay)), message: result.message };
  }

  getConnections() {
    return this.request('/connections', { timeoutMs: 4000 });
  }
}
