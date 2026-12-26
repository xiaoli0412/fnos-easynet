export class ApiError extends Error {
  constructor(message, { status = 0, code = 'NETWORK_ERROR' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

let unauthorizedHandler = null;
export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = handler;
}

export async function request(path, { method = 'GET', body, redirectOn401 = true } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('暂时连不上 EasyNet 服务，请确认面板与 mihomo 仍在运行。');
  }

  let payload = null;
  try { payload = await response.json(); } catch { payload = null; }
  if (!response.ok) {
    const info = payload?.error;
    const error = new ApiError(info?.message || '请求没有成功，请稍后再试。', {
      status: response.status,
      code: info?.code || 'REQUEST_FAILED',
    });
    if (response.status === 401 && redirectOn401 && unauthorizedHandler) unauthorizedHandler();
    throw error;
  }
  return payload;
}

export const api = {
  authStatus: () => request('/api/auth/status'),
  login: (password) => request('/api/auth/login', { method: 'POST', body: { password }, redirectOn401: false }),
  changePassword: (currentPassword, newPassword) => request('/api/auth/password', { method: 'POST', body: { currentPassword, newPassword }, redirectOn401: false }),
  logout: () => request('/api/auth/logout', { method: 'POST', body: {}, redirectOn401: false }),
  groups: () => request('/api/groups'),
  summary: () => request('/api/summary'),
  nodes: () => request('/api/nodes'),
  setMode: (mode) => request('/api/mode', { method: 'POST', body: { mode } }),
  selectNode: (name, group) => request('/api/proxy/select', { method: 'POST', body: group ? { name, group } : { name } }),
  testDelay: (name) => request('/api/nodes/delay', { method: 'POST', body: { name } }),
  testAllDelays: () => request('/api/nodes/delay', { method: 'POST', body: { all: true } }),
  addSubscription: ({ name, url }) => request('/api/subscriptions', { method: 'POST', body: { name, url } }),
  refreshSubscription: (id) => request(`/api/subscriptions/${encodeURIComponent(id)}/refresh`, { method: 'POST', body: {} }),
  activateSubscription: (id) => request(`/api/subscriptions/${encodeURIComponent(id)}/activate`, { method: 'POST', body: {} }),
  deleteSubscription: (id) => request(`/api/subscriptions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  diagnoseIp: () => request('/api/diagnostics/ip', { method: 'POST', body: {} }),
  diagnoseServices: () => request('/api/diagnostics/services', { method: 'POST', body: {} }),
};
