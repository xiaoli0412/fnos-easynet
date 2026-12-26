export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

const integerFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
const dateTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function formatCount(value) {
  return integerFormat.format(Math.max(0, Number(value) || 0));
}

export function formatRateParts(bytesPerSecond) {
  const value = Math.max(0, Number(bytesPerSecond) || 0);
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let index = 0;
  let scaled = value;
  while (scaled >= 1024 && index < units.length - 1) {
    scaled /= 1024;
    index += 1;
  }
  const digits = scaled >= 100 ? 0 : 1;
  return { value: scaled.toFixed(digits), unit: units[index] };
}

export function formatRate(bytesPerSecond) {
  const { value, unit } = formatRateParts(bytesPerSecond);
  return `${value} ${unit}`;
}

export function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let scaled = value / 1024;
  let index = 0;
  while (scaled >= 1024 && index < units.length - 1) {
    scaled /= 1024;
    index += 1;
  }
  return `${scaled >= 100 ? scaled.toFixed(0) : scaled >= 10 ? scaled.toFixed(1) : scaled.toFixed(2)} ${units[index]}`;
}

export function formatDelay(delay) {
  if (delay === null || delay === undefined || !Number.isFinite(Number(delay)) || Number(delay) <= 0) return null;
  return `${Math.max(1, Math.round(Number(delay)))} ms`;
}

export function delayClass(delay) {
  if (delay === null || delay === undefined || !Number.isFinite(Number(delay)) || Number(delay) <= 0) return 'is-idle';
  if (delay < 160) return 'is-fast';
  if (delay < 320) return 'is-medium';
  return 'is-slow';
}

export function formatDateTime(value) {
  if (!value) return '还没有更新记录';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '更新时间未知';
  return dateTimeFormat.format(date);
}

export function timeAgo(value, now = Date.now()) {
  if (!value) return '等待首次更新';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '更新时间未知';
  const seconds = Math.max(0, Math.round((now - date.getTime()) / 1000));
  if (seconds < 45) return '刚刚更新';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return formatDateTime(value);
}

export function formatToday(date = new Date()) {
  return new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(date);
}

export function formatClock(date = new Date()) {
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(date);
}

export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (days) return `${days} 天 ${hours} 小时`;
  if (hours) return `${hours} 小时 ${minutes} 分`;
  if (minutes) return `${minutes} 分 ${secs} 秒`;
  return `${secs} 秒`;
}

export function formatDateTimeShort(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(date);
}

export function nodeTypeLabel(type) {
  const labels = {
    Shadowsocks: 'SS', ShadowsocksR: 'SSR', Vmess: 'VMess', Vless: 'VLESS', Trojan: 'Trojan',
    Hysteria: 'Hysteria', Hysteria2: 'Hysteria2', Tuic: 'TUIC', WireGuard: 'WireGuard', Ssh: 'SSH', Direct: '直连',
  };
  return labels[type] || String(type || '节点');
}

export function policyLabel(type) {
  return { URLTest: '自动择优', Fallback: '故障转移', Selector: '手动选择' }[type] || type || '策略组';
}

export function routeLabel(name) {
  if (!name) return '尚未选择';
  if (name === 'DIRECT') return 'DIRECT · 直连';
  return name;
}

export function isDirect(name) {
  return name === 'DIRECT' || name === 'COMPATIBLE' || name === 'PASS';
}

/**
 * Subscription metadata arrives from different controller versions: counters may
 * be camelCase, and expiry may be epoch seconds, epoch milliseconds, or an ISO
 * timestamp. Normalize only for rendering; never feed these values into policy.
 */
export function normalizeTraffic(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const upload = Math.max(0, Number(raw.upload ?? raw.Upload ?? raw.up ?? 0) || 0);
  const download = Math.max(0, Number(raw.download ?? raw.Download ?? raw.down ?? 0) || 0);
  const total = Math.max(0, Number(raw.total ?? raw.Total ?? 0) || 0);
  const rawExpire = raw.expireAt ?? raw.Expire ?? raw.expire;
  let expireAt = null;
  if (typeof rawExpire === 'number' && Number.isFinite(rawExpire) && rawExpire > 0) {
    expireAt = new Date(rawExpire < 1e12 ? rawExpire * 1000 : rawExpire);
  } else if (typeof rawExpire === 'string' && rawExpire.trim()) {
    const value = rawExpire.trim();
    const date = /^\d+(?:\.\d+)?$/.test(value)
      ? new Date(Number(value) < 1e12 ? Number(value) * 1000 : Number(value))
      : new Date(value);
    if (!Number.isNaN(date.getTime())) expireAt = date;
  }
  if (!upload && !download && !total && !expireAt) return null;
  return { upload, download, total, used: upload + download, expireAt };
}
