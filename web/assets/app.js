import { api, ApiError, setUnauthorizedHandler } from './api.js';
import { TrafficChart } from './charts.js';
import {
  escapeHtml, formatCount, formatRateParts, formatBytes, formatDelay, delayClass,
  formatDateTime, formatDateTimeShort, timeAgo, formatClock, formatDuration, nodeTypeLabel, policyLabel, routeLabel,
} from './format.js';
import { flagMarkup, nodeGeo, inferNodeGeo, renderMap } from './geo.js';

const root = document.querySelector('#app');
const toastRegion = document.querySelector('#toast-region');
const confirmDialog = document.querySelector('#confirm-dialog');
const ROUTES = ['/', '/nodes', '/subscriptions', '/diagnostics', '/settings'];
const PAGE_META = {
  '/': ['运行总览', 'EasyNet · 运行总览'],
  '/nodes': ['节点与策略', 'EasyNet · 节点与策略'],
  '/subscriptions': ['订阅管理', 'EasyNet · 订阅管理'],
  '/diagnostics': ['网络诊断', 'EasyNet · 网络诊断'],
  '/settings': ['系统设置', 'EasyNet · 系统设置'],
};
const MANAGED = ['节点选择', '自动选择', '故障转移'];
const STATUS_LABELS = { reachable: '可达', restricted: '受限', unreachable: '不可达', indeterminate: '不确定' };
const GRADE_LABELS = { excellent: '优秀', good: '良好', fair: '一般', low: '较低', unknown: '未知' };

const state = {
  authenticated: false, booted: false, replacingForced: false,
  route: parseRoute(location.pathname), mobileNavOpen: false,
  loginBusy: false, loginError: '', loginNotice: '',
  passwordMode: '', passwordBusy: false, passwordError: '',
  summary: null, nodesData: null, dataLoading: false, dataError: '', dataInFlight: null,
  refreshing: false, overviewNotice: '',
  traffic: { current: {}, history: [], live: null }, streamConnected: false,
  mapMode: localStorage.getItem('easynet-map') === 'china' ? 'china' : 'world',
  nodeAction: '', policyAction: '', delayAll: false, nodeBusy: new Set(), nodeErrors: new Map(), nodeNotice: '',
  nodeQuery: '', nodeFilter: 'all', refreshingSubs: new Set(), activatingSub: '', deletingSub: '',
  subBusy: false, subForm: { name: '', url: '' }, subFormError: '', subError: '',
  modeBusy: '', modeError: '',
  ipResult: null, ipBusy: false, ipError: '', servicesResult: null, servicesBusy: false, servicesError: '',
  pendingDelete: null,
};

let chart = null;
let eventSource = null;
let pollTimer = null;

function parseRoute(pathname) {
  const cleaned = pathname.replace(/\/+$/, '') || '/';
  return ROUTES.includes(cleaned) ? cleaned : '/';
}
function icon(name, extra = '') {
  return `<svg class="icon${extra ? ` ${extra}` : ''}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}
function spinner(label = '') {
  return `<span class="spinner" aria-hidden="true"></span>${label ? `<span>${escapeHtml(label)}</span>` : ''}`;
}
function brandMark(extra = '') {
  return `<svg class="brand-mark${extra ? ` ${extra}` : ''}" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="6" fill="currentColor"/><path d="M7 7.5h10M7 12h7M7 16.5h10" fill="none" stroke="#071016" stroke-width="1.9" stroke-linecap="square"/></svg>`;
}
function applyTheme() {
  document.documentElement.dataset.theme = 'dark';
  document.documentElement.style.colorScheme = 'dark';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#090b0d');
}
function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// ── Notifications and confirmation ──────────────────────────────────────────
function toast(message, type = 'success') {
  if (!toastRegion) return;
  const node = document.createElement('div');
  const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  node.className = `toast toast-${type}`;
  node.dataset.toastId = id;
  node.setAttribute('role', type === 'error' ? 'alert' : 'status');
  node.innerHTML = `${icon(type === 'error' ? 'warning-octagon' : type === 'info' ? 'info' : 'check-circle')}<span>${escapeHtml(message)}</span>`;
  toastRegion.append(node);
  while (toastRegion.children.length > 3) toastRegion.firstElementChild?.remove();
  setTimeout(() => {
    node.classList.add('is-leaving');
    setTimeout(() => node.remove(), prefersReducedMotion() ? 0 : 220);
  }, type === 'error' ? 6500 : 4200);
}
confirmDialog?.addEventListener('close', () => {
  const pending = state.pendingDelete;
  state.pendingDelete = null;
  if (confirmDialog.returnValue === 'confirm' && pending) deleteSubscription(pending.id, pending.name);
});

// ── Authentication views ────────────────────────────────────────────────────
function renderBoot() {
  root.innerHTML = `<div class="boot-screen" role="status"><div class="boot-brand">${brandMark()}<span>EasyNet</span></div><span class="spinner"></span><p>正在连接本地服务…</p></div>`;
}
function renderBootError(message) {
  root.innerHTML = `<main class="gate-page"><div class="gate-brand">${brandMark()}<span>EasyNet</span><small>mihomo 控制台</small></div><section class="gate-card gate-error"><span class="gate-icon">${icon('plug')}</span><p class="micro-label">SERVICE UNAVAILABLE</p><h1>未能连接 EasyNet 服务</h1><p>${escapeHtml(message || '请确认服务正在运行，然后重试。')}</p><button class="btn btn-primary" type="button" data-action="retry-boot">${icon('refresh')}<span>重新连接</span></button></section></main>`;
}
function renderLogin(notice = '') {
  state.loginNotice = notice || state.loginNotice;
  root.innerHTML = `<main class="gate-page">
    <header class="gate-top"><div class="gate-brand">${brandMark()}<span>EasyNet</span><small>mihomo 控制台</small></div><span class="gate-version">v2.0</span></header>
    <section class="gate-card" aria-labelledby="login-heading">
      <span class="gate-icon">${icon('lock-simple')}</span>
      <p class="micro-label">LOCAL CONTROL PLANE</p><h1 id="login-heading">登录控制台</h1>
      <p class="gate-copy">输入管理密码以管理代理、订阅与网络诊断。</p>
      ${state.loginNotice ? `<div class="notice notice-info" role="status">${icon('info')}<span>${escapeHtml(state.loginNotice)}</span></div>` : ''}
      <form id="login-form" novalidate>
        <input type="text" name="username" value="admin" autocomplete="username" class="visually-hidden" tabindex="-1" aria-hidden="true">
        <div class="field"><label for="login-password">管理密码</label>
          <div class="input-affix"><input id="login-password" name="password" type="password" autocomplete="current-password" placeholder="输入密码" required aria-describedby="login-error login-hint"><button class="field-action" type="button" data-action="toggle-password" data-target="login-password" aria-label="显示密码">${icon('eye')}</button></div>
        </div>
        <p class="field-error" id="login-error" data-error-copy role="alert" ${state.loginError ? '' : 'hidden'}>${escapeHtml(state.loginError)}</p>
        <button class="btn btn-primary btn-block login-submit" type="submit" ${state.loginBusy ? 'disabled' : ''}>${state.loginBusy ? spinner('正在验证…') : '<span>登录</span><span class="key-hint">↵</span>'}</button>
        <p class="field-hint" id="login-hint">首次使用请输入初始密码 <code>admin</code>，登录后需立即修改。会话仅保存在 HttpOnly Cookie 中。</p>
      </form>
      <footer class="gate-foot"><span>自托管网络控制台</span><span>mihomo</span></footer>
    </section>
    <p class="gate-bottom">EasyNet for fnOS · 本地运行</p>
  </main>`;
  if (state.loginError) root.querySelector('#login-password')?.focus();
}
function passwordRulesMarkup() {
  return `<ul class="password-rules" id="password-rules" aria-label="新密码要求"><li data-rule="length">${icon('check')}<span>至少 8 个字符</span></li><li data-rule="not-initial">${icon('check')}<span>不使用初始密码 admin</span></li><li data-rule="not-blank">${icon('check')}<span>不只包含空格</span></li></ul>`;
}
function updatePasswordRules(value) {
  const rules = { length: value.length >= 8, 'not-initial': value.length > 0 && value !== 'admin', 'not-blank': value.length > 0 && value.trim().length > 0 };
  for (const el of root.querySelectorAll('#password-rules [data-rule]')) el.classList.toggle('is-met', Boolean(rules[el.dataset.rule]));
}
function renderPasswordChange(mode = 'voluntary', notice = '') {
  state.passwordMode = mode;
  const forced = mode === 'forced';
  root.innerHTML = `<main class="gate-page gate-page-password">
    <header class="gate-top"><div class="gate-brand">${brandMark()}<span>EasyNet</span><small>mihomo 控制台</small></div></header>
    <section class="gate-card password-card" aria-labelledby="password-heading">
      <span class="gate-icon">${icon('key')}</span><p class="micro-label">${forced ? 'FIRST LOGIN · PASSWORD UPDATE' : 'ACCOUNT SECURITY'}</p>
      <h1 id="password-heading">${forced ? '设置新的管理密码' : '修改管理密码'}</h1>
      <p class="gate-copy">${forced ? '当前使用的是初始密码 admin。完成修改后才能进入控制台。' : '验证当前密码后，设置一个新的管理密码。'}</p>
      ${notice ? `<div class="notice notice-info" role="status">${icon('info')}<span>${escapeHtml(notice)}</span></div>` : ''}
      <form id="password-change-form" novalidate>
        <input type="text" name="username" value="admin" autocomplete="username" class="visually-hidden" tabindex="-1" aria-hidden="true">
        ${forced ? '' : `<div class="field"><label for="password-current">当前密码</label><div class="input-affix"><input id="password-current" name="current-password" type="password" autocomplete="current-password" placeholder="输入当前管理密码" required><button class="field-action" type="button" data-action="toggle-password" data-target="password-current" aria-label="显示当前密码">${icon('eye')}</button></div></div>`}
        <div class="field"><label for="password-new">新密码</label><div class="input-affix"><input id="password-new" name="new-password" type="password" autocomplete="new-password" placeholder="至少 8 个字符" required minlength="8" aria-describedby="password-error password-rules"><button class="field-action" type="button" data-action="toggle-password" data-target="password-new" aria-label="显示新密码">${icon('eye')}</button></div></div>
        <div class="field"><label for="password-confirm">确认新密码</label><div class="input-affix"><input id="password-confirm" name="confirm-password" type="password" autocomplete="new-password" placeholder="再次输入新密码" required><button class="field-action" type="button" data-action="toggle-password" data-target="password-confirm" aria-label="显示确认密码">${icon('eye')}</button></div></div>
        ${passwordRulesMarkup()}
        <p class="field-error" id="password-error" data-error-copy role="alert" ${state.passwordError ? '' : 'hidden'}>${escapeHtml(state.passwordError)}</p>
        <button class="btn btn-primary btn-block password-submit" type="submit" ${state.passwordBusy ? 'disabled' : ''}>${state.passwordBusy ? spinner('正在更新…') : forced ? '<span>更新密码并进入控制台</span>' : '<span>确认修改</span>'}</button>
        ${forced ? `<button class="btn btn-quiet btn-block" type="button" data-action="logout">${icon('logout')}<span>退出登录</span></button>` : '<button class="btn btn-quiet btn-block" type="button" data-action="cancel-password-change">取消，返回控制台</button>'}
      </form>
    </section>
    <p class="gate-bottom">密码仅以派生哈希保存在服务器上</p>
  </main>`;
  if (state.passwordError) (state.passwordError.includes('当前') ? root.querySelector('#password-current') : root.querySelector('#password-new'))?.focus();
  else root.querySelector(forced ? '#password-new' : '#password-current')?.focus();
}

// ── Shell and navigation ────────────────────────────────────────────────────
function navLink(path, iconName, label, mobile = false) {
  return `<a class="nav-item${mobile ? ' mobile-link' : ''}" href="${path}" data-route="${path}">${icon(iconName,'nav-icon')}<span class="nav-label">${label}</span><span class="nav-index">${path === '/' ? '01' : path === '/nodes' ? '02' : path === '/subscriptions' ? '03' : path === '/diagnostics' ? '04' : '05'}</span></a>`;
}
function coreStatusText() { return state.summary?.core?.online ? '在线' : '离线'; }
function renderShell() {
  document.body.classList.remove('nav-open');
  root.innerHTML = `<div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="/" data-route="/" aria-label="EasyNet 首页">${brandMark()}<span class="brand-copy"><strong>EasyNet</strong><small>mihomo console</small></span></a>
      <nav class="side-nav" aria-label="主导航"><p class="nav-caption">工作台</p>${navLink('/','overview','运行总览')}${navLink('/nodes','nodes','节点与策略')}${navLink('/subscriptions','subs','订阅管理')}<p class="nav-caption nav-caption-second">系统</p>${navLink('/diagnostics','gauge','网络诊断')}${navLink('/settings','settings','系统设置')}</nav>
      <div class="sidebar-bottom"><div class="sidebar-core"><span class="status-dot"></span><div><small>mihomo 核心</small><strong data-bind="core-text">${coreStatusText()}</strong></div></div><button class="sidebar-logout" type="button" data-action="logout" aria-label="退出登录">${icon('logout')}<span>退出登录</span></button></div>
    </aside>
    <header class="mobile-bar"><a class="brand" href="/" data-route="/" aria-label="EasyNet 首页">${brandMark()}<span class="brand-copy"><strong>EasyNet</strong></span></a><div class="mobile-actions"><button class="icon-btn" type="button" data-action="refresh-all" aria-label="刷新数据">${icon('refresh')}</button><button class="icon-btn menu-toggle" type="button" data-action="toggle-menu" aria-controls="mobile-navigation" aria-expanded="false" aria-label="打开导航菜单"><span class="menu-glyph"><i></i><i></i></span></button></div></header>
    <div class="mobile-scrim" data-action="close-menu"></div>
    <nav id="mobile-navigation" class="mobile-nav" aria-label="移动端导航" hidden><div class="mobile-nav-main"><p class="nav-caption">导航</p><div class="mobile-nav-links">${navLink('/','overview','运行总览',true)}${navLink('/nodes','nodes','节点与策略',true)}${navLink('/subscriptions','subs','订阅管理',true)}${navLink('/diagnostics','gauge','网络诊断',true)}${navLink('/settings','settings','系统设置',true)}</div></div><div class="mobile-nav-bottom"><div class="sidebar-core"><span class="status-dot"></span><div><small>mihomo 核心</small><strong data-bind="core-text">${coreStatusText()}</strong></div></div><button class="btn btn-quiet mobile-logout" type="button" data-action="logout">${icon('logout')}<span>退出登录</span></button></div></nav>
    <main id="main" class="main-content" tabindex="-1"></main>
  </div>`;
  updateMobileMenu();
}
function updateNav() {
  for (const item of root.querySelectorAll('.nav-item')) {
    if (item.dataset.route === state.route) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
  }
}
function updateMobileMenu({ returnFocus = false } = {}) {
  const shell = root.querySelector('.app-shell');
  if (!shell) return;
  const drawer = shell.querySelector('#mobile-navigation');
  const toggle = shell.querySelector('.menu-toggle');
  const open = state.mobileNavOpen && state.authenticated;
  shell.classList.toggle('menu-open', open);
  document.body.classList.toggle('nav-open', open);
  if (drawer) drawer.hidden = !open;
  if (toggle) {
    toggle.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? '关闭导航菜单' : '打开导航菜单');
  }
  if (!open && returnFocus) toggle?.focus();
  if (open) return; chart?.resume?.();
}
function setMobileNav(open, { returnFocus = false } = {}) {
  state.mobileNavOpen = Boolean(open);
  updateMobileMenu({ returnFocus });
  if (open) root.querySelector('.mobile-link')?.focus();
}
function pageHeader({ eyebrow, title, subtitle, actions = '' }) {
  return `<header class="page-head"><div class="page-head-copy"><p class="eyebrow">${eyebrow}</p><h1>${title}</h1><p class="page-subtitle">${subtitle}</p></div>${actions ? `<div class="page-head-side">${actions}</div>` : ''}</header>`;
}
function corePill() {
  const online = Boolean(state.summary?.core?.online);
  return `<span class="core-pill ${online ? 'is-online' : 'is-offline'}" data-bind="core-pill"><i class="status-dot"></i><span data-bind="core-text">${online ? '核心在线' : '核心离线'}</span></span>`;
}
function errorPanel(message, action, label) {
  return `<div class="inline-error" role="alert">${icon('warning-octagon')}<div><strong>数据没有加载成功</strong><p>${escapeHtml(message || '请稍后重试。')}</p></div>${action ? `<button class="btn btn-soft btn-small" type="button" data-action="${action}">${escapeHtml(label)}</button>` : ''}</div>`;
}
function skeletonPage(title) {
  return `<div class="page"><header class="page-head"><div class="page-head-copy"><p class="eyebrow">EASYNET / MIHOMO</p><h1>${title}</h1></div></header><div class="skeleton-stack" role="status" aria-label="正在加载页面数据"><div class="skeleton skeleton-banner"></div><div class="skeleton-grid"><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div></div></div>`;
}

// ── Overview ────────────────────────────────────────────────────────────────
function activeSummarySub() {
  const subs = state.nodesData?.subscriptions || state.summary?.subscriptions || [];
  return subs.find((sub) => sub.active) || subs.find((sub) => sub.ready) || null;
}
function activePolicyName() {
  const groups = state.nodesData?.groups || [];
  const rootGroup = groups.find((g) => g.name === '节点选择' || g.type === 'Selector');
  const raw = rootGroup?.now || state.summary?.selectedBy;
  return ['自动选择', '故障转移'].includes(raw) ? raw : '节点选择';
}
function selectedNode() {
  return (state.nodesData?.nodes || []).find((n) => n.selected || n.name === state.summary?.selected) || null;
}
function normalizeTraffic(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const upload = Number(raw.upload ?? raw.Upload ?? raw.up ?? 0) || 0;
  const download = Number(raw.download ?? raw.Download ?? raw.down ?? 0) || 0;
  const total = Number(raw.total ?? raw.Total ?? 0) || 0;
  let expire = Number(raw.expireAt ?? raw.Expire ?? raw.expire ?? 0) || 0;
  if (expire > 0 && expire < 1e12) expire *= 1000;
  if (!upload && !download && !total && !expire) return null;
  return { upload, download, total, used: upload + download, expireAt: expire > 0 ? new Date(expire) : null };
}
function subscriptionTraffic(sub) {
  return normalizeTraffic(sub?.traffic || sub?.subscriptionInfo || sub?.subscription?.info || sub?.metadata?.subscriptionInfo);
}
function trafficMeter(sub, compact = false) {
  const t = subscriptionTraffic(sub);
  if (!t) return `<p class="traffic-unavailable">${icon('info')}<span>订阅源未提供流量与到期信息</span></p>`;
  const percent = t.total > 0 ? Math.min(100, Math.max(0, (t.used / t.total) * 100)) : 0;
  const expired = t.expireAt && t.expireAt.getTime() <= Date.now();
  return `<div class="plan-meter${compact ? ' is-compact' : ''}"><div class="plan-meter-head"><span>已用流量</span><strong>${formatBytes(t.used)}${t.total > 0 ? ` <small>/ ${formatBytes(t.total)}</small>` : ''}</strong></div>${t.total > 0 ? `<div class="meter-track" role="progressbar" aria-label="订阅流量已用比例" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent.toFixed(1)}"><span style="width:${percent.toFixed(1)}%"></span></div>` : ''}<div class="plan-meter-foot"><span>${t.total > 0 ? `剩余 ${formatBytes(Math.max(0, t.total - t.used))}` : '不限流量'}</span><span class="${expired ? 'is-expired' : ''}">${t.expireAt ? `${expired ? '已到期' : '到期'} ${formatDateTimeShort(t.expireAt)}` : '长期有效'}</span></div></div>`;
}
function mapPanel() {
  const nodes = state.nodesData?.nodes || [];
  const located = nodes.filter((node) => nodeGeo(node)).length;
  const selected = state.summary?.selected || '';
  const geo = nodeGeo({ name: selected });
  return `<section class="panel geo-panel" aria-labelledby="geo-heading">
    <header class="panel-head"><div><p class="micro-label">NODE GEOGRAPHY</p><h2 id="geo-heading">节点分布</h2></div><div class="segmented" role="group" aria-label="地图范围"><button type="button" class="${state.mapMode === 'world' ? 'is-active' : ''}" data-action="map-mode" data-mode="world" aria-pressed="${state.mapMode === 'world'}">全球</button><button type="button" class="${state.mapMode === 'china' ? 'is-active' : ''}" data-action="map-mode" data-mode="china" aria-pressed="${state.mapMode === 'china'}">中国</button></div></header>
    <div class="geo-stage">${renderMap({ mode: state.mapMode, nodes, selectedName: selected, ip: state.ipResult, label: state.mapMode === 'china' ? '中国节点与当前出口分布地图' : '全球节点与当前出口分布地图' })}<div class="geo-coordinates"><span>${state.mapMode === 'china' ? 'CN / REGIONAL VIEW' : 'WORLD / EQUIRECTANGULAR'}</span><span>${located} / ${nodes.length} 节点已定位</span></div></div>
    <footer class="geo-foot"><div class="geo-current">${flagMarkup(geo?.code || 'UN', { size: 'sm', label: geo?.name || '未知地区' })}<span>当前出口</span><strong>${escapeHtml(selected || '尚未选择')}</strong></div><p>按节点名称及地区标识离线推断，仅作分布参考。</p></footer>
  </section>`;
}
function subscriptionSnapshot() {
  const sub = activeSummarySub();
  if (!sub) return `<section class="panel snapshot-panel"><header class="panel-head"><div><p class="micro-label">ACTIVE SOURCE</p><h2>当前订阅</h2></div></header><div class="snapshot-empty"><span class="empty-icon">${icon('cloud')}</span><strong>还没有可用订阅</strong><p>添加订阅地址后会在这里展示它的流量与有效期。</p><a class="btn btn-soft btn-small" href="/subscriptions" data-route="/subscriptions">添加订阅</a></div></section>`;
  return `<section class="panel snapshot-panel" aria-labelledby="snapshot-heading"><header class="panel-head"><div><p class="micro-label">ACTIVE SOURCE</p><h2 id="snapshot-heading">当前订阅</h2></div><span class="pill pill-success">${icon('check-circle')}<span>已启用</span></span></header><div class="snapshot-body"><div class="snapshot-title"><span class="source-icon">${icon('cloud')}</span><div><strong>${escapeHtml(sub.name)}</strong><small>${escapeHtml(sub.host || '订阅来源')}</small></div></div>${trafficMeter(sub, true)}</div><footer class="snapshot-foot"><span>${icon('clock')}更新于 ${escapeHtml(timeAgo(sub.updatedAt))}</span><a class="text-link" href="/subscriptions" data-route="/subscriptions">管理订阅 ${icon('arrow')}</a></footer></section>`;
}
function templateOverview() {
  const s = state.summary;
  const nodes = state.nodesData?.nodes || [];
  const selected = s?.selected || nodes.find((n) => n.selected)?.name || 'DIRECT';
  const chosen = selectedNode();
  const geo = inferNodeGeo(selected);
  const online = Boolean(s?.core?.online);
  const modeLabel = s?.mode === 'tun' ? 'TUN 透明代理' : '系统代理';
  const delay = formatDelay(chosen?.delay ?? s?.selectedDelay);
  const selectedType = chosen ? nodeTypeLabel(chosen.type) : selected === 'DIRECT' ? '直连' : '代理节点';
  const policyName = activePolicyName();
  const q = state.traffic.current || {};
  const down = formatRateParts(q.down || 0);
  const up = formatRateParts(q.up || 0);
  return `<div class="page page-overview">
    ${pageHeader({ eyebrow:'CONTROL / OVERVIEW', title:'运行总览', subtitle:'实时流量、当前出口与订阅状态。', actions:`${corePill()}<button class="icon-btn surf" type="button" data-action="refresh-all" aria-label="刷新数据" ${state.refreshing ? 'disabled' : ''}>${state.refreshing ? spinner() : icon('refresh')}</button>` })}
    ${state.dataError ? errorPanel(state.dataError, 'refresh-all', '重新加载') : ''}
    <section class="metric-strip" aria-label="实时运行指标">
      <article class="metric-panel is-down"><div class="metric-panel-head"><span class="metric-sigil">${icon('download')}</span><span>实时下行</span><small>DOWNLOAD</small></div><div class="metric-figure"><strong data-bind="metric-down">${down.value}</strong><span data-bind="metric-down-unit">${down.unit}</span></div><div class="metric-baseline"><i></i><span>当前出口实时速率</span></div></article>
      <article class="metric-panel is-up"><div class="metric-panel-head"><span class="metric-sigil">${icon('upload')}</span><span>实时上行</span><small>UPLOAD</small></div><div class="metric-figure"><strong data-bind="metric-up">${up.value}</strong><span data-bind="metric-up-unit">${up.unit}</span></div><div class="metric-baseline"><i></i><span>当前出口实时速率</span></div></article>
      <article class="metric-panel"><div class="metric-panel-head"><span class="metric-sigil">${icon('activity')}</span><span>活跃连接</span><small>CONNECTIONS</small></div><div class="metric-figure"><strong data-bind="metric-connections">${formatCount(s?.stats?.connections || 0)}</strong><span>个</span></div><div class="metric-baseline"><i></i><span>核心当前跟踪的连接数</span></div></article>
      <article class="metric-panel"><div class="metric-panel-head"><span class="metric-sigil">${icon('pulse')}</span><span>出口延迟</span><small>LATENCY</small></div><div class="metric-figure"><strong data-bind="metric-delay" class="${selected === 'DIRECT' ? 'is-text' : ''}">${selected === 'DIRECT' ? '直连' : (delay || '待测')}</strong></div><div class="metric-baseline"><i></i><span>${chosen?.delay ? '最近一次真实测速' : '前往节点页测速'}</span></div></article>
    </section>
    <div class="overview-primary">
      <section class="panel traffic-panel" aria-labelledby="traffic-heading"><header class="panel-head"><div><p class="micro-label">LIVE TRANSFER · 90 SEC</p><h2 id="traffic-heading">实时流量</h2></div><div class="traffic-head-right"><span class="legend"><i class="legend-down"></i>下行</span><span class="legend"><i class="legend-up"></i>上行</span><span class="live-badge" data-bind="traffic-live" data-state="connecting"><i></i><span>连接中</span></span></div></header><div class="chart-shell"><canvas id="traffic-canvas" role="img" aria-label="最近 90 秒实时流量曲线，蓝色为下行，橙色为上行"></canvas><div class="chart-tip" hidden></div></div><footer class="traffic-totals"><div><span>累计下载</span><strong data-bind="stat-download">${formatBytes((state.traffic.current.ts ? state.traffic.current.downTotal : null) ?? s?.stats?.down ?? s?.stats?.downTotal ?? 0)}</strong></div><div><span>累计上传</span><strong data-bind="stat-upload">${formatBytes((state.traffic.current.ts ? state.traffic.current.upTotal : null) ?? s?.stats?.up ?? s?.stats?.upTotal ?? 0)}</strong></div><div class="traffic-source"><i></i><span>mihomo /traffic 实时采样</span></div></footer></section>
      <section class="panel exit-panel" aria-labelledby="exit-heading"><header class="panel-head"><div><p class="micro-label">CURRENT EXIT</p><h2 id="exit-heading">当前出口</h2></div><span class="route-state ${online ? 'is-on' : ''}"><i></i>${online ? '运行中' : '核心离线'}</span></header><div class="exit-body"><div class="exit-orbit">${flagMarkup(geo?.code || 'UN', { size: 'xl', label: geo?.name || '未知地区' })}<span class="exit-orbit-ring"></span><span class="exit-orbit-node"></span></div><p class="exit-region">${escapeHtml(geo?.place || geo?.name || '出口地区未知')}</p><h3 class="exit-name">${escapeHtml(routeLabel(selected))}</h3><div class="exit-tags"><span class="pill">${escapeHtml(selectedType)}</span><span class="pill">${escapeHtml(policyName)}</span>${delay ? `<span class="pill pill-latency ${delayClass(chosen?.delay ?? s?.selectedDelay)}">${delay}</span>` : ''}</div></div><dl class="exit-facts"><div><dt>分流模式</dt><dd>${modeLabel}</dd></div><div><dt>当前策略</dt><dd>${escapeHtml(policyName)}</dd></div><div><dt>可用节点</dt><dd>${nodes.length} 个</dd></div></dl><a class="btn btn-soft btn-block" href="/nodes" data-route="/nodes"><span>切换节点与策略</span>${icon('arrow')}</a></section>
    </div>
    <div class="overview-secondary">${mapPanel()}${subscriptionSnapshot()}</div>
    <section class="panel system-strip" aria-labelledby="runinfo-heading"><header class="panel-head"><div><p class="micro-label">RUNTIME</p><h2 id="runinfo-heading">运行信息</h2></div><span class="engine-mark">${icon('chip')}<span>MIHOMO${s?.core?.version ? ` ${escapeHtml(s.core.version)}` : ''}</span></span></header><dl class="system-facts"><div><dt>规则模式</dt><dd>规则分流 · 私网直连</dd></div><div><dt>控制接口</dt><dd><code>127.0.0.1:9097</code> · Bearer</dd></div><div><dt>TUN 接管</dt><dd>${s?.tunnelReady ? '已就绪' : '未启用'}</dd></div><div><dt>订阅来源</dt><dd>${formatCount(s?.subscriptions?.length || 0)} 个 · ${formatCount(nodes.length)} 节点</dd></div><div><dt>最近同步</dt><dd>${formatDateTime(s?.subscriptions?.find((item) => item.active)?.updatedAt || s?.stats?.updatedAt || s?.updatedAt)}</dd></div></dl></section>
  </div>`;
}
function initChart() {
  const canvas = root.querySelector('#traffic-canvas');
  const tip = root.querySelector('.chart-tip');
  if (!canvas || !tip) return;
  chart = new TrafficChart(canvas, tip);
  chart.setData(state.traffic);
}

// ── Nodes and policy groups ─────────────────────────────────────────────────
function nodeMatches(node) {
  const query = state.nodeQuery.trim().toLowerCase();
  const geo = nodeGeo(node);
  const haystack = `${node.name} ${node.type || ''} ${geo?.name || ''} ${geo?.place || ''}`.toLowerCase();
  if (query && !query.split(/\s+/).every((part) => haystack.includes(part))) return false;
  if (state.nodeFilter === 'available') return Boolean(node.alive) && !state.nodeErrors.has(node.name);
  if (state.nodeFilter === 'failed') return !node.alive || state.nodeErrors.has(node.name);
  return true;
}
function nodeRow(node) {
  const geo = nodeGeo(node);
  const provider = (state.nodesData?.subscriptions || []).find((sub) => sub.id === node.providerId);
  const delay = formatDelay(node.delay);
  const error = state.nodeErrors.get(node.name);
  const busy = state.nodeBusy.has(node.name);
  const acting = state.nodeAction === node.name;
  const selected = Boolean(node.selected || node.name === state.summary?.selected);
  const stateText = error ? (error.includes('测速超时') ? '测速超时' : '测速失败') : delay || '未测速';
  return `<article class="node-row${selected ? ' is-selected' : ''}${error ? ' has-error' : ''}" data-node="${escapeHtml(node.name)}">
    <div class="node-identity">${flagMarkup(geo?.code || 'UN', { size: 'md', label: geo?.name || '地区未知' })}<div class="node-copy"><div class="node-name-line"><h3>${escapeHtml(node.name)}</h3>${selected ? `<span class="active-tag">${icon('check')}当前出口</span>` : ''}</div><div class="node-meta"><span class="protocol-badge">${escapeHtml(nodeTypeLabel(node.type))}</span><span>${escapeHtml(geo?.place || geo?.name || '地区未知')}</span><span class="meta-sep"></span><span>${escapeHtml(provider?.name || '本地节点')}</span></div></div></div>
    <div class="node-signal"><span class="signal-label">延迟</span><strong class="signal-value ${busy ? '' : delayClass(node.delay)}${error ? ' is-timeout' : ''}"${error ? ` title="${escapeHtml(error)}"` : ''}>${busy ? spinner() : escapeHtml(stateText)}</strong></div>
    <div class="node-actions"><button class="btn btn-ghost btn-small" type="button" data-action="delay-node" data-name="${escapeHtml(node.name)}" aria-label="测试 ${escapeHtml(node.name)} 的延迟" ${busy || state.delayAll ? 'disabled' : ''}>${busy ? spinner() : icon('bolt')}<span>测速</span></button><button class="btn ${selected ? 'btn-selected' : 'btn-soft'} btn-small" type="button" data-action="select-node" data-name="${escapeHtml(node.name)}" ${selected || acting ? 'disabled' : ''}>${acting ? spinner('切换中…') : selected ? `${icon('check')}<span>使用中</span>` : '<span>设为当前</span>'}</button></div>
  </article>`;
}
function nodesResultsMarkup() {
  const nodes = (state.nodesData?.nodes || []).filter(nodeMatches);
  if (!(state.nodesData?.nodes || []).length) return `<div class="empty-state"><span class="empty-icon">${icon('nodes')}</span><h3>没有可用节点</h3><p>添加一个包含代理节点的订阅，或检查订阅源是否已更新。</p><a class="btn btn-primary btn-small" href="/subscriptions" data-route="/subscriptions">添加订阅</a></div>`;
  if (!nodes.length) return `<div class="empty-state is-compact"><span class="empty-icon">${icon('compass-rose')}</span><h3>没有匹配的节点</h3><p>调整搜索关键词或状态筛选。</p><button class="btn btn-soft btn-small" type="button" data-action="clear-node-filter">清除筛选</button></div>`;
  return `<div class="node-list">${nodes.map(nodeRow).join('')}</div>`;
}
function policyCards(groups) {
  const chosenPolicy = activePolicyName();
  const order = [...MANAGED.map((name) => groups.find((g) => g.name === name)).filter(Boolean), ...groups.filter((g) => !MANAGED.includes(g.name))];
  return order.map((group) => {
    const auto = group.type === 'URLTest' || group.type === 'Fallback';
    const active = auto ? chosenPolicy === group.name : chosenPolicy === '节点选择';
    const busy = state.policyAction === group.name;
    return `<article class="policy-card${active ? ' is-active' : ''}"><div class="policy-card-head"><span class="policy-icon">${icon(auto ? group.type === 'URLTest' ? 'gauge' : 'shield' : 'tune')}</span><div><h3>${escapeHtml(group.name)}</h3><p>${escapeHtml(policyLabel(group.type))}</p></div>${active ? `<span class="active-tag">${icon('check')}生效中</span>` : ''}</div><div class="policy-now"><span>当前指向</span><strong title="${escapeHtml(group.now || '')}">${escapeHtml(group.now || (group.type === 'Selector' ? state.summary?.selected : '尚无可用节点') || '—')}</strong></div>${auto ? `<button class="btn ${active ? 'btn-selected' : 'btn-soft'} btn-small btn-block" type="button" data-action="use-policy" data-name="${escapeHtml(group.name)}" ${active || busy || state.policyAction ? 'disabled' : ''}>${busy ? spinner('切换中…') : active ? `${icon('check')}<span>当前策略</span>` : (group.type === 'Fallback' ? '<span>启用故障转移</span>' : '<span>启用自动择优</span>')}</button>` : `<p class="policy-hint">从下方选择节点即切换为手动出口</p>`}</article>`;
  }).join('');
}
function templateNodes() {
  const data = state.nodesData;
  const allNodes = data?.nodes || [];
  const groups = data?.groups || [];
  const showing = allNodes.filter(nodeMatches).length;
  const available = allNodes.filter((n) => n.alive && !state.nodeErrors.has(n.name)).length;
  return `<div class="page page-nodes">
    ${pageHeader({ eyebrow:'ROUTING / POLICY', title:'节点与策略', subtitle:'切换出口与策略组，按真实延迟选择可用节点。', actions:`<button class="btn btn-soft" type="button" data-action="delay-all" ${state.delayAll || !allNodes.length ? 'disabled' : ''}>${state.delayAll ? spinner('测速中…') : `${icon('pulse')}<span>全部测速</span>`}</button><button class="icon-btn surf" type="button" data-action="refresh-all" aria-label="刷新节点与策略" ${state.refreshing ? 'disabled' : ''}>${state.refreshing ? spinner() : icon('refresh')}</button>` })}
    ${state.dataError ? errorPanel(state.dataError, 'refresh-all', '重新加载') : ''}${state.nodeNotice ? `<div class="notice notice-info" role="status">${icon('info')}<span>${escapeHtml(state.nodeNotice)}</span></div>` : ''}
    <section class="policy-section" aria-labelledby="policy-heading"><div class="section-heading"><div><p class="micro-label">PROXY GROUPS</p><h2 id="policy-heading">策略组</h2></div><span class="section-count">${groups.length} 组 · ${available} / ${allNodes.length} 节点健康</span></div>${groups.length ? `<div class="policy-grid">${policyCards(groups)}</div>` : `<div class="panel empty-inline">${icon('tune')}<div><strong>核心尚未返回策略组</strong><p>${data?.core?.online === false ? 'mihomo 核心当前离线，恢复后会自动重建策略。' : '添加可用订阅后，策略组会显示在这里。'}</p></div></div>`}</section>
    <section class="nodes-section" aria-labelledby="node-list-heading"><div class="section-heading"><div><p class="micro-label">AVAILABLE EXITS</p><h2 id="node-list-heading">代理节点</h2></div><span class="section-count" id="nodes-showing">显示 ${showing} / ${allNodes.length}</span></div>
      <div class="nodes-toolbar"><label class="search-box" for="node-search">${icon('compass-rose')}<span class="visually-hidden">搜索节点或地区</span><input id="node-search" type="search" placeholder="搜索节点、地区或协议" autocomplete="off" value="${escapeHtml(state.nodeQuery)}" aria-controls="nodes-results"></label><div class="segmented filter-group" role="group" aria-label="按节点状态筛选"><button type="button" class="${state.nodeFilter === 'all' ? 'is-active' : ''}" data-action="node-filter" data-filter="all" aria-pressed="${state.nodeFilter === 'all'}">全部</button><button type="button" class="${state.nodeFilter === 'available' ? 'is-active' : ''}" data-action="node-filter" data-filter="available" aria-pressed="${state.nodeFilter === 'available'}">可用</button><button type="button" class="${state.nodeFilter === 'failed' ? 'is-active' : ''}" data-action="node-filter" data-filter="failed" aria-pressed="${state.nodeFilter === 'failed'}">异常</button></div></div>
      <div id="nodes-results" aria-live="polite">${nodesResultsMarkup()}</div>
    </section>
  </div>`;
}

// ── Subscriptions ───────────────────────────────────────────────────────────
function templateSubscriptions() {
  const subs = state.nodesData?.subscriptions || state.summary?.subscriptions || [];
  return `<div class="page page-subscriptions">
    ${pageHeader({ eyebrow:'SOURCES / SUBSCRIPTIONS', title:'订阅管理', subtitle:'管理节点来源、流量信息与当前生效的订阅。', actions:`<button class="icon-btn surf" type="button" data-action="refresh-all" aria-label="刷新订阅列表" ${state.refreshing ? 'disabled' : ''}>${state.refreshing ? spinner() : icon('refresh')}</button>` })}
    ${state.dataError ? errorPanel(state.dataError, 'refresh-all', '重新加载') : ''}${state.subError ? `<div class="inline-error" role="alert">${icon('warning-octagon')}<div><strong>订阅操作没有完成</strong><p>${escapeHtml(state.subError)}</p></div><button class="icon-btn" type="button" data-action="dismiss-sub-error" aria-label="关闭错误提示">${icon('close')}</button></div>` : ''}
    <section class="panel add-sub-panel" aria-labelledby="add-sub-heading"><header class="panel-head"><div><p class="micro-label">NEW SOURCE</p><h2 id="add-sub-heading">添加订阅</h2></div><span class="engine-mark">${icon('link')}<span>HTTP / HTTPS</span></span></header>
      <form id="add-sub-form" class="add-sub-form" novalidate><div class="field"><label for="sub-name">名称 <span>可选</span></label><input id="sub-name" class="text-input" name="sub-name" type="text" maxlength="48" autocomplete="off" placeholder="例如：主力节点" value="${escapeHtml(state.subForm.name)}"></div><div class="field field-url"><label for="sub-url">订阅地址</label><input id="sub-url" class="text-input" name="sub-url" type="url" maxlength="2048" autocomplete="off" spellcheck="false" placeholder="https://example.com/subscription" value="${escapeHtml(state.subForm.url)}" required ${state.subFormError ? 'aria-invalid="true" aria-describedby="sub-form-error"' : ''}></div><button class="btn btn-primary add-sub-submit" type="submit" ${state.subBusy ? 'disabled' : ''}>${state.subBusy ? spinner('正在拉取…') : `${icon('plus')}<span>添加订阅</span>`}</button></form>
      <div class="form-notes"><p class="field-error" id="sub-form-error" role="alert" ${state.subFormError ? '' : 'hidden'}>${escapeHtml(state.subFormError)}</p><p class="field-hint">${icon('shield')}<span>订阅地址仅保存在服务器配置中，列表只展示域名。添加成功后可随时切换启用。</span></p></div>
    </section>
    <section class="subs-section" aria-labelledby="sub-list-heading"><div class="section-heading"><div><p class="micro-label">CONFIGURED SOURCES</p><h2 id="sub-list-heading">已配置订阅</h2></div><span class="section-count">${subs.length} 个来源 · ${subs.filter((s) => s.active).length} 个启用</span></div>
      ${subs.length ? `<div class="sub-list">${subs.map((sub, index) => { const active = Boolean(sub.active); const refreshing = state.refreshingSubs.has(sub.id); const activating = state.activatingSub === sub.id; const traffic = subscriptionTraffic(sub); return `<article class="panel sub-row${active ? ' is-active' : ''}"><div class="sub-main"><div class="sub-title-line"><span class="sub-index">${String(index + 1).padStart(2, '0')}</span><h3>${escapeHtml(sub.name)}</h3>${active ? `<span class="pill pill-success">${icon('check-circle')}<span>当前启用</span></span>` : ''}</div><p class="sub-host">${icon('link')}<code>${escapeHtml(sub.host || '未知来源')}</code></p><dl class="sub-facts"><div><dt>可用节点</dt><dd>${formatCount(sub.nodes || 0)}</dd></div><div><dt>最近更新</dt><dd title="${escapeHtml(formatDateTime(sub.updatedAt))}">${escapeHtml(timeAgo(sub.updatedAt))}</dd></div><div><dt>添加时间</dt><dd>${escapeHtml(formatDateTimeShort(sub.createdAt))}</dd></div><div><dt>状态</dt><dd class="${sub.ready ? 'is-ready' : 'is-attention'}">${sub.ready ? '节点已就绪' : '等待可用节点'}</dd></div></dl>${traffic ? `<div class="sub-traffic">${trafficMeter(sub)}</div>` : ''}</div><div class="sub-actions"><button class="btn ${active ? 'btn-selected' : 'btn-primary'} btn-small" type="button" data-action="activate-sub" data-id="${escapeHtml(sub.id)}" ${active || activating ? 'disabled' : ''}>${activating ? spinner('切换中…') : active ? `${icon('check')}<span>使用中</span>` : `${icon('bolt')}<span>设为当前</span>`}</button><button class="btn btn-soft btn-small" type="button" data-action="refresh-sub" data-id="${escapeHtml(sub.id)}" ${refreshing ? 'disabled' : ''}>${refreshing ? spinner('更新中…') : `${icon('refresh')}<span>更新节点</span>`}</button><button class="icon-btn surf danger-icon" type="button" data-action="remove-sub" data-id="${escapeHtml(sub.id)}" aria-label="移除订阅 ${escapeHtml(sub.name)}" ${state.deletingSub === sub.id ? 'disabled' : ''}>${state.deletingSub === sub.id ? spinner() : icon('trash')}</button></div></article>`; }).join('')}</div>` : `<div class="panel empty-state"><span class="empty-icon">${icon('cloud')}</span><h3>还没有订阅</h3><p>在上方填写订阅名称和地址，mihomo 会拉取真实节点并可随时切换。</p></div>`}
    </section>
  </div>`;
}

// ── Diagnostics ─────────────────────────────────────────────────────────────
function ipResultMarkup() {
  const r = state.ipResult;
  if (!r) return `<div class="diagnostic-empty"><span class="radar-empty">${icon('fingerprint')}</span><h3>等待检测公网出口</h3><p>请求会通过当前选中的 mihomo 出口发出，读取公开 IP 与风险信号。</p>${state.ipBusy ? `<span class="scanning" role="status">${spinner()}<span>正在经当前出口查询…</span></span>` : `<button class="btn btn-primary" type="button" data-action="probe-ip">${icon('fingerprint')}<span>开始 IP 检测</span></button>`}</div>`;
  const purity = r.purity || {};
  const score = Math.max(0, Math.min(100, Number(score0(purity))));
  const country = r.country || {};
  const flags = r.flags || {};
  const flagTags = [flags.proxy && ['proxy','代理标识'], flags.hosting && ['hosting','数据中心'], flags.mobile && ['mobile','移动网络']].filter(Boolean);
  const reasons = Array.isArray(purity.reasons) ? purity.reasons : [];
  return `<div class="ip-result">
    <div class="ip-identity"><div class="ip-label">公网出口 IP <span>·</span> ${escapeHtml(r.ip || '未知')}</div><div class="ip-headline"><h3>${escapeHtml(r.ip || '—')}</h3><button class="icon-btn surf" type="button" data-action="copy-ip" data-value="${escapeHtml(r.ip || '')}" aria-label="复制公网 IP" ${r.ip ? '' : 'disabled'}>${icon('copy')}</button></div><div class="ip-location">${flagMarkup(country.code || 'UN', { size: 'lg', label: country.name || '未知国家' })}<strong>${escapeHtml(country.name || '未知国家或地区')}</strong><span>${escapeHtml([r.city, r.region].filter(Boolean).join(', ') || '城市未知')}</span></div><p class="ip-org">${escapeHtml([r.org || r.isp || '未知运营商', r.asn ? `AS${r.asn}` : null].filter(Boolean).join(' · '))}</p><div class="ip-tags">${flagTags.length ? flagTags.map(([code]) => `<span class="signal-tag signal-${code}">${escapeHtml(flagTags.find((f) => f[0] === code)[1])}</span>`).join('') : '<span class="signal-tag">未发现显著风险标记</span>'}</div><dl class="ip-facts"><div><dt>连接类型</dt><dd>${escapeHtml(connectionLabel(r.connectionType))}</dd></div><div><dt>时区</dt><dd>${escapeHtml(r.timezone || '未知')}</dd></div><div><dt>域名</dt><dd>${escapeHtml(r.domain || '未知')}</dd></div><div><dt>检测时间</dt><dd>${escapeHtml(formatClock(new Date(r.checkedAt || Date.now())))}</dd></div></dl></div>
    <div class="purity-block"><div class="purity-ring" style="--score:${score}" role="img" aria-label="IP 纯净度评分 ${score} 分，等级 ${escapeHtml(GRADE_LABELS[purity.grade] || purity.label || purity.grade || '未知')}"><div><strong>${score}</strong><span>/ 100</span></div></div><p class="purity-caption">IP 纯净度 <strong>${escapeHtml(GRADE_LABELS[purity.grade] || purity.label || purity.grade || '未知')}</strong></p><span class="micro-label">PUBLIC SIGNAL SCORE</span></div>
    <div class="signal-breakdown"><h4>信号拆解</h4><ul>${reasons.length ? reasons.map((reason) => `<li class="${Number(reason.effect) < 0 ? 'is-negative' : 'is-neutral'}"><span class="reason-dot"></span><span>${escapeHtml(reason.text || reason.code || '信号')}</span><code>${Number(reason.effect) > 0 ? '+' : ''}${Number(reason.effect) || 0}</code></li>`).join('') : '<li><span>暂无可用信号</span></li>'}</ul><p class="purity-note">${icon('info')}<span>${escapeHtml(r.mismatch ? '两个公开数据源返回的 IP 不一致，评分已扣减。' : '评分基于公开代理、托管与移动网络标记，仅作网络特征参考。')}</span></p></div>
  </div>`;
}
function score0(purity) { return purity.score ?? 0; }
function connectionLabel(type) {
  return { residential:'住宅宽带', business:'企业网络', mobile:'移动网络', datacenter:'数据中心 / 托管', hosting:'托管服务', unknown:'未确定' }[type] || type || '未确定';
}
function serviceRows(results) {
  return results.map((r) => `<li class="service-row status-${escapeHtml(r.status)}"><div class="service-name"><span class="service-status-dot"></span><div><strong>${escapeHtml(r.name)}</strong><small>${escapeHtml(r.targetHost || '')}</small></div></div><div class="service-result"><span class="service-latency">${Number.isFinite(r.latencyMs) ? `${Math.round(r.latencyMs)} ms` : '—'}</span><span class="service-pill">${escapeHtml(STATUS_LABELS[r.status] || r.status)}</span></div></li>`).join('');
}
function servicesMarkup() {
  const r = state.servicesResult;
  if (!r) return `<div class="diagnostic-empty"><span class="radar-empty">${icon('globe')}</span><h3>等待检测服务可达性</h3><p>通过当前出口并发探测常用国内与国际服务，并记录 HTTP 状态和延迟。</p>${state.servicesBusy ? `<span class="scanning" role="status">${spinner()}<span>正在检测服务可达性…</span></span>` : `<button class="btn btn-soft" type="button" data-action="probe-services">${icon('globe')}<span>开始服务检测</span></button>`}</div>`;
  const results = r.results || [];
  const domestic = results.filter((item) => item.category === 'domestic');
  const international = results.filter((item) => item.category !== 'domestic');
  const summary = r.summary || {};
  const col = (title, sub, items, iconName) => `<div class="service-column"><header><div class="service-col-title"><span class="service-col-icon">${icon(iconName)}</span><div><h3>${title}</h3><p>${sub}</p></div></div><span class="section-count">${items.filter((i) => i.status === 'reachable').length} / ${items.length} 可达</span></header><ul class="service-list">${serviceRows(items)}</ul></div>`;
  return `<div class="service-summary" aria-label="服务检测汇总">${['reachable','restricted','unreachable','indeterminate'].map((key) => `<span class="summary-chip status-${key}"><i></i>${STATUS_LABELS[key]} <strong>${Number(summary[key] || 0)}</strong></span>`).join('')}<span class="checked-at">${icon('clock')}${escapeHtml(formatClock(new Date(r.checkedAt || Date.now())))} 完成 · 超时 ${Math.round((r.timeoutMs || 0) / 100) / 10}s</span></div><div class="service-columns">${col('国内服务','DOMESTIC REACHABILITY',domestic,'map-trifold')}${col('国际服务','INTERNATIONAL REACHABILITY',international,'globe-hemisphere-east')}</div><p class="purity-note service-note">${icon('info')}<span>“可达”仅表示收到正常 HTTP 响应；地区限制、版权解锁和账号可用性无法由单次探测确定。</span></p>`;
}
function templateDiagnostics() {
  const busyAll = state.ipBusy || state.servicesBusy;
  const selected = state.summary?.selected || '当前出口';
  return `<div class="page page-diagnostics">
    ${pageHeader({ eyebrow:'NETWORK / DIAGNOSTICS', title:'网络诊断', subtitle:'检测当前出口的公网身份、IP 纯净度与服务可达性。', actions:`<button class="btn btn-primary" type="button" data-action="probe-all" ${busyAll ? 'disabled' : ''}>${busyAll ? spinner('正在检测…') : `${icon('pulse')}<span>一键全面检测</span>`}</button>` })}
    <div class="diagnostic-scope"><span class="scope-dot"></span><span>检测路径</span><code>本机 → mihomo mixed:7890 → ${escapeHtml(selected)} → 目标</code></div>
    <section class="panel ip-panel" aria-labelledby="ip-heading"><header class="panel-head"><div><p class="micro-label">EXIT INTELLIGENCE</p><h2 id="ip-heading">出口 IP 与纯净度</h2></div>${state.ipResult ? `<span class="pill ${state.ipBusy ? '' : 'pill-success'}">${state.ipBusy ? spinner('重新检测中') : `${icon('identification-card')}<span>实时结果</span>`}</span>` : ''}</header>${state.ipError ? `<div class="inline-error" role="alert">${icon('warning-octagon')}<div><strong>IP 检测没有完成</strong><p>${escapeHtml(state.ipError)}</p></div><button class="btn btn-soft btn-small" type="button" data-action="probe-ip">重试</button></div>` : ''}${ipResultMarkup()}</section>
    <section class="panel services-panel" aria-labelledby="services-heading"><header class="panel-head"><div><p class="micro-label">SERVICE REACHABILITY</p><h2 id="services-heading">国内外服务检测</h2></div>${state.servicesResult ? `<button class="btn btn-ghost btn-small" type="button" data-action="probe-services" ${state.servicesBusy ? 'disabled' : ''}>${state.servicesBusy ? spinner('检测中…') : `${icon('refresh')}<span>重新检测</span>`}</button>` : ''}</header>${state.servicesError ? `<div class="inline-error" role="alert">${icon('warning-octagon')}<div><strong>服务检测没有完成</strong><p>${escapeHtml(state.servicesError)}</p></div><button class="btn btn-soft btn-small" type="button" data-action="probe-services">重试</button></div>` : ''}${servicesMarkup()}</section>
    <section class="panel dns-panel"><div class="dns-icon">${icon('globe-simple')}</div><div><h3>分流与 DNS</h3><p>私网地址与本地面板直连；国内域名走直连解析，国际流量按规则经当前策略出口转发。</p></div><dl><div><dt>代理入口</dt><dd><code>mixed :7890</code></dd></div><div><dt>控制接口</dt><dd><code>loopback :9097</code></dd></div><div><dt>当前模式</dt><dd>${state.summary?.mode === 'tun' ? 'TUN 透明代理' : '系统代理'}</dd></div></dl></section>
  </div>`;
}

// ── Settings ────────────────────────────────────────────────────────────────
function templateSettings() {
  const s = state.summary;
  const mode = s?.mode || 'proxy';
  return `<div class="page page-settings">
    ${pageHeader({ eyebrow:'SYSTEM / SETTINGS', title:'系统设置', subtitle:'管理分流模式、访问密码与运行信息。' })}
    <div class="settings-layout"><div class="settings-main">
      <section class="panel settings-panel" aria-labelledby="mode-heading"><header class="panel-head"><div><p class="micro-label">TRAFFIC MODE</p><h2 id="mode-heading">分流模式</h2></div><span class="pill">${mode === 'tun' ? 'TUN' : 'PROXY'}</span></header><p class="settings-lead">选择本机流量如何进入 mihomo。切换会真实重载核心配置，并在失败时回退到原模式。</p>
        <div class="mode-grid"><button class="mode-option${mode === 'proxy' ? ' is-current' : ''}" type="button" data-action="set-mode" data-mode="proxy" aria-pressed="${mode === 'proxy'}" ${state.modeBusy ? 'disabled' : ''}><span class="mode-option-icon">${icon('terminal-window')}</span><span class="mode-option-copy"><strong>系统代理 <small>Proxy</small></strong><span>通过 <code>:7890</code> 提供 HTTP / SOCKS 混合代理，客户端按需指向该端口。</span></span><span class="mode-radio">${state.modeBusy === 'proxy' ? spinner() : mode === 'proxy' ? icon('check') : ''}</span></button><button class="mode-option${mode === 'tun' ? ' is-current' : ''}" type="button" data-action="set-mode" data-mode="tun" aria-pressed="${mode === 'tun'}" ${state.modeBusy ? 'disabled' : ''}><span class="mode-option-icon">${icon('broadcast')}</span><span class="mode-option-copy"><strong>TUN 透明代理 <small>Tunnel</small></strong><span>创建 TUN 虚拟网卡接管主机流量，需要 <code>/dev/net/tun</code> 与 <code>NET_ADMIN</code>。</span></span><span class="mode-radio">${state.modeBusy === 'tun' ? spinner() : mode === 'tun' ? icon('check') : ''}</span></button></div>
        ${state.modeError ? `<div class="inline-error" role="alert">${icon('warning-octagon')}<div><strong>模式切换未生效</strong><p>${escapeHtml(state.modeError)}</p></div></div>` : ''}<div class="mode-status"><span class="status-dot ${s?.tunnelReady ? 'is-online' : ''}"></span><span>${mode === 'tun' ? (s?.tunnelReady ? 'TUN 已由核心确认创建，透明接管正在运行。' : '当前 TUN 未就绪，请检查容器设备与内核权限。') : '代理服务正在监听，私网、本机与规则外流量按 mihomo 规则处理。'}</span></div>
      </section>
      <section class="panel settings-panel" aria-labelledby="security-heading"><header class="panel-head"><div><p class="micro-label">ACCESS CONTROL</p><h2 id="security-heading">访问密码</h2></div><span class="pill pill-success">${icon('lock-key-open')}<span>已登录</span></span></header><p class="settings-lead">首次登录必须修改初始密码 admin。修改后密码仅以派生哈希保存在服务器；会话存放在 HttpOnly Cookie 中，有效期 30 天。</p><div class="security-actions"><button class="btn btn-soft" type="button" data-action="change-password">${icon('key')}<span>修改管理密码</span></button><button class="btn btn-quiet btn-danger-soft" type="button" data-action="logout">${icon('logout')}<span>退出登录</span></button></div></section>
    </div><aside class="settings-aside"><section class="panel about-panel"><header class="panel-head"><div><p class="micro-label">ABOUT</p><h2>控制台信息</h2></div>${brandMark()}</header><dl class="about-facts"><div><dt>EasyNet</dt><dd>2.1.0</dd></div><div><dt>mihomo 核心</dt><dd>${s?.core?.online ? escapeHtml(s.core.version || '在线') : '离线'}</dd></div><div><dt>界面主题</dt><dd>深色 · 固定</dd></div><div><dt>规则引擎</dt><dd>规则分流</dd></div><div><dt>控制接口</dt><dd><code>127.0.0.1:9097</code></dd></div><div><dt>秘密存储</dt><dd>仅服务端</dd></div></dl><p class="about-note">面板与 mihomo 同宿主机运行。公网访问请在前方配置 TLS 反向代理。</p></section></aside></div>
  </div>`;
}

// ── Rendering and data loading ──────────────────────────────────────────────
function destroyChart() { chart?.destroy?.(); chart = null; }
function renderCurrentRoute({ focusSelector = '' } = {}) {
  if (!state.authenticated) return;
  destroyChart();
  const main = root.querySelector('#main');
  if (!main) return;
  const needsData = state.route !== '/diagnostics' && state.route !== '/settings';
  updateNav();
  const [title, docTitle] = PAGE_META[state.route] || PAGE_META['/'];
  if (needsData && !state.summary && state.dataLoading) main.innerHTML = skeletonPage(title);
  else if (state.route === '/') main.innerHTML = templateOverview(); else if (state.route === '/nodes') main.innerHTML = templateNodes(); else if (state.route === '/subscriptions') main.innerHTML = templateSubscriptions(); else if (state.route === '/diagnostics') main.innerHTML = templateDiagnostics(); else main.innerHTML = templateSettings();
  document.title = docTitle;
  updateDynamicUI();
  if (state.route === '/') initChart();
  if (focusSelector) { const el = root.querySelector(focusSelector); el?.focus(); if (el instanceof HTMLInputElement) { const length = el.value.length; try { el.setSelectionRange(length, length); } catch {} } }
}
function updateDynamicUI() {
  updateTrafficUI();
  const online = Boolean(state.summary?.core?.online);
  for (const el of root.querySelectorAll('[data-bind="core-text"]')) el.textContent = online ? (el.closest('.sidebar-core') ? '在线' : '核心在线') : (el.closest('.sidebar-core') ? '离线' : '核心离线');
  for (const el of root.querySelectorAll('.sidebar-core')) el.classList.toggle('is-offline', !online);
  for (const el of root.querySelectorAll('[data-bind="core-pill"]')) { el.classList.toggle('is-online', online); el.classList.toggle('is-offline', !online); }
}
function updateTrafficUI() {
  if (!state.authenticated) return;
  const current = state.traffic.current || {};
  const down = formatRateParts(current.down || 0);
  const up = formatRateParts(current.up || 0);
  const setText = (bind, value) => { for (const el of root.querySelectorAll(`[data-bind="${bind}"]`)) el.textContent = value; };
  setText('metric-down', down.value); setText('metric-down-unit', down.unit); setText('metric-up', up.value); setText('metric-up-unit', up.unit);
  const s = state.summary;
  const live = current.ts ? current : s?.stats;
  if (live) {
    setText('stat-download', formatBytes(live.downTotal ?? live.down ?? 0));
    setText('stat-upload', formatBytes(live.upTotal ?? live.up ?? 0));
  }
  if (s?.stats) setText('metric-connections', formatCount(s.stats.connections || 0));
  const selected = s?.selected || '';
  const node = selectedNode();
  const d = selected === 'DIRECT' ? '直连' : formatDelay(node?.delay ?? s?.selectedDelay) || '待测';
  setText('metric-delay', d);
  const badge = state.streamConnected && state.traffic.live !== false ? { state:'live', text:'实时' } : state.streamConnected ? { state:'connecting', text:'等待采样' } : { state:'offline', text:'连接中断' };
  for (const el of root.querySelectorAll('[data-bind="traffic-live"]')) { el.dataset.state = badge.state; const text = el.querySelector('span'); if (text) text.textContent = badge.text; }
}
async function refreshAll({ silent = false } = {}) {
  if (!state.authenticated) return;
  if (state.dataInFlight) return state.dataInFlight;
  if (!silent) { state.dataLoading = !state.summary; state.refreshing = true; state.dataError = ''; }
  updateManualRefreshButtons();
  state.dataInFlight = (async () => {
    try {
      const [summary, nodesData] = await Promise.all([api.summary(), api.nodes()]);
      if (!state.authenticated) return;
      state.summary = summary; state.nodesData = nodesData; state.dataError = '';
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      state.dataError = error.message;
      if (state.summary) state.summary = { ...state.summary, core: { online: false, version: null }, tunnelReady: false };
    } finally {
      state.dataInFlight = null; state.dataLoading = false; state.refreshing = false;
      if (state.authenticated) { if (state.route === '/' || state.route === '/nodes' || state.route === '/subscriptions') renderCurrentRoute(); else { renderCurrentRoute(); } }
    }
  })();
  return state.dataInFlight;
}
function updateManualRefreshButtons() {
  for (const el of root.querySelectorAll('[data-action="refresh-all"]')) {
    el.disabled = state.refreshing || state.dataLoading;
    if (state.refreshing) el.innerHTML = spinner();
  }
}
async function refreshSummarySilently() {
  if (!state.authenticated) return;
  try {
    const summary = await api.summary();
    if (!state.authenticated) return;
    state.summary = summary;
    if (!state.dataError) updateDynamicUI();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return;
    if (state.summary) state.summary = { ...state.summary, core: { online: false, version: null }, tunnelReady: false };
    updateDynamicUI();
  }
}
function startLive() {
  stopLive();
  if (typeof EventSource === 'undefined') return;
  eventSource = new EventSource('/api/events');
  eventSource.onopen = () => { state.streamConnected = true; updateTrafficUI(); };
  eventSource.addEventListener('traffic', (event) => {
    try {
      const payload = JSON.parse(event.data);
      state.traffic = { current: payload.current || {}, history: Array.isArray(payload.history) ? payload.history : state.traffic.history, live: payload.live };
      if (state.route === '/') { chart?.setData(state.traffic); updateTrafficUI(); }
    } catch { /* Ignore malformed stream samples. */ }
  });
  eventSource.onerror = () => { state.streamConnected = false; state.traffic.live = false; updateTrafficUI(); };
  pollTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshSummarySilently(); }, 10000);
}
function stopLive() {
  eventSource?.close(); eventSource = null;
  if (pollTimer) clearInterval(pollTimer); pollTimer = null;
  state.streamConnected = false;
}
function enterApp() {
  state.authenticated = true; state.passwordMode = ''; state.passwordError = ''; state.loginError = ''; state.loginNotice = ''; state.mobileNavOpen = false;
  renderShell(); renderCurrentRoute(); startLive(); refreshAll();
}
function navigate(path, { replace = false, focus = true } = {}) {
  if (!state.authenticated) return;
  const clean = ROUTES.includes(path) ? path : '/';
  if (clean !== location.pathname) { history[replace ? 'replaceState' : 'pushState']({ route: clean }, '', clean); }
  state.route = clean; state.mobileNavOpen = false; updateMobileMenu(); renderCurrentRoute();
  if (focus) { window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' }); root.querySelector('#main')?.focus({ preventScroll: true }); }
}

// ── Actions ─────────────────────────────────────────────────────────────────
async function handleLogin(event) {
  event.preventDefault();
  if (state.loginBusy) return;
  const password = root.querySelector('#login-password')?.value || '';
  state.loginError = '';
  if (!password) { state.loginError = '请输入管理密码。'; renderLogin(); return; }
  state.loginBusy = true; state.loginNotice = ''; renderLogin();
  try {
    const result = await api.login(password);
    state.loginBusy = false;
    if (result?.mustChangePassword) renderPasswordChange('forced'); else enterApp();
  } catch (error) {
    state.loginBusy = false;
    state.loginError = error.status === 429 ? '尝试次数过多，请稍后再试。' : error.message || '登录没有成功，请重试。';
    renderLogin();
  }
}
async function handlePasswordChange(event) {
  event.preventDefault();
  if (state.passwordBusy) return;
  const forced = state.passwordMode === 'forced';
  const currentPassword = forced ? 'admin' : root.querySelector('#password-current')?.value || '';
  const newPassword = root.querySelector('#password-new')?.value || '';
  const confirmPassword = root.querySelector('#password-confirm')?.value || '';
  let message = '';
  if (!forced && !currentPassword) message = '请输入当前管理密码。';
  else if (newPassword.length < 8) message = '新密码至少需要 8 个字符。';
  else if (!newPassword.trim()) message = '新密码不能只包含空白字符。';
  else if (newPassword === 'admin') message = '新密码不能继续使用初始密码 admin。';
  else if (!forced && newPassword === currentPassword) message = '新密码需要与当前密码不同。';
  else if (newPassword !== confirmPassword) message = '两次输入的新密码不一致。';
  if (message) { state.passwordError = message; renderPasswordChange(state.passwordMode); return; }
  state.passwordBusy = true; state.passwordError = ''; renderPasswordChange(forced ? 'forced' : 'voluntary');
  try {
    await api.changePassword(currentPassword, newPassword);
    state.passwordBusy = false;
    toast('管理密码已更新');
    enterApp();
  } catch (error) {
    state.passwordBusy = false;
    if (error instanceof ApiError && error.status === 401) { renderLogin(error.message || '当前密码不正确，请重新登录。'); return; }
    state.passwordError = error.message || '密码没有更新成功，请重试。'; renderPasswordChange(forced ? 'forced' : 'voluntary');
  }
}
async function handleLogout() {
  try { await api.logout(); } catch { /* Clear local state regardless. */ }
  state.authenticated = false; state.summary = null; state.nodesData = null; state.diagnosticsIp = null;
  stopLive(); destroyChart(); state.mobileNavOpen = false; document.body.classList.remove('nav-open');
  renderLogin();
}
async function selectNode(name) {
  if (state.nodeAction) return;
  state.nodeAction = name; state.nodeNotice = ''; renderCurrentRoute();
  try {
    await api.selectNode(name);
    await refreshAll();
    toast(`当前出口已切换为 ${name}`);
  } catch (error) {
    state.dataError = error.message; renderCurrentRoute();
  } finally { state.nodeAction = ''; if (state.authenticated && state.dataError) renderCurrentRoute(); }
}
async function usePolicy(name) {
  if (state.policyAction) return;
  state.policyAction = name; state.nodeNotice = ''; renderCurrentRoute();
  try {
    await api.selectNode(name, '节点选择');
    await refreshAll();
    toast(name === '自动选择' ? '已启用自动择优，将按实测延迟选择节点' : '已启用故障转移，主节点不可用时会切换备用');
  } catch (error) { state.nodeNotice = error.message; renderCurrentRoute(); }
  finally { state.policyAction = ''; if (state.authenticated && state.nodeNotice) renderCurrentRoute(); }
}
async function delayNode(name) {
  if (state.nodeBusy.has(name) || state.delayAll) return;
  state.nodeBusy.add(name); state.nodeErrors.delete(name); state.nodeNotice = ''; renderCurrentRoute();
  try {
    const response = await api.testDelay(name);
    const result = response?.result || response;
    const ok = result?.ok !== false && Number(result?.delay) > 0;
    if (ok) {
      const node = state.nodesData?.nodes?.find((n) => n.name === name); if (node) { node.delay = Number(result.delay); node.alive = true; }
      toast(`${name} · ${formatDelay(result.delay)}`);
    } else { state.nodeErrors.set(name, result?.error || '超时'); toast(`${name} 未返回有效延迟`, 'error'); }
  } catch (error) { state.nodeErrors.set(name, error.message); toast(`${name} · ${error.message}`, 'error'); }
  finally { state.nodeBusy.delete(name); if (state.authenticated) renderCurrentRoute(); }
}
async function delayAll() {
  if (state.delayAll) return;
  state.delayAll = true; state.nodeErrors.clear(); state.nodeNotice = ''; renderCurrentRoute();
  try {
    const response = await api.testAllDelays();
    const results = response?.results || [];
    let okCount = 0;
    for (const result of results) {
      const node = state.nodesData?.nodes?.find((n) => n.name === result.name);
      if (result.ok && Number(result.delay) > 0) { okCount += 1; if (node) { node.delay = Number(result.delay); node.alive = true; } } else { state.nodeErrors.set(result.name, result.error || '超时'); if (node) node.alive = false; }
    }
    state.nodeNotice = `测速完成：${okCount} 个可用，${results.length - okCount} 个超时或不可用。延迟单位为毫秒（ms）。`;
    toast(`测速完成 · ${okCount} / ${results.length} 可用`, results.length ? 'success' : 'info');
  } catch (error) { state.nodeNotice = `全部测速失败：${error.message}`; }
  finally { state.delayAll = false; if (state.authenticated) renderCurrentRoute(); }
}
async function setMode(mode) {
  if (state.modeBusy || state.summary?.mode === mode) return;
  state.modeBusy = mode; state.modeError = ''; renderCurrentRoute();
  try {
    const response = await api.setMode(mode);
    if (response?.summary) state.summary = response.summary;
    await refreshAll(); toast(mode === 'tun' ? 'TUN 透明代理已启用' : '已切换到系统代理模式');
  } catch (error) { state.modeError = error.message; renderCurrentRoute(); }
  finally { state.modeBusy = ''; if (state.authenticated) renderCurrentRoute(); }
}
async function submitAddSubscription(event) {
  event.preventDefault();
  if (state.subBusy) return;
  const name = root.querySelector('#sub-name')?.value ?? state.subForm.name;
  const url = root.querySelector('#sub-url')?.value ?? state.subForm.url;
  state.subForm = { name, url }; state.subFormError = ''; state.subError = '';
  if (!url.trim()) { state.subFormError = '请填写订阅地址。'; renderCurrentRoute({ focusSelector: '#sub-url' }); return; }
  try { const parsed = new URL(url.trim()); if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(); } catch { state.subFormError = '请输入以 http:// 或 https:// 开头的有效订阅地址。'; renderCurrentRoute({ focusSelector: '#sub-url' }); return; }
  state.subBusy = true; renderCurrentRoute();
  try {
    const added = await api.addSubscription({ name: name.trim(), url: url.trim() });
    state.subForm = { name:'', url:'' }; state.subBusy = false; await refreshAll();
    toast(`订阅「${added?.name || name.trim() || '已添加'}」已更新并拉取节点`); renderCurrentRoute();
  } catch (error) { state.subBusy = false; state.subFormError = error.message || '订阅没有添加成功。'; renderCurrentRoute(); }
}
async function refreshSubscription(id) {
  if (state.refreshingSubs.has(id)) return;
  state.refreshingSubs.add(id); state.subError = ''; renderCurrentRoute();
  try { const result = await api.refreshSubscription(id); await refreshAll(); const name = state.nodesData?.subscriptions?.find((s) => s.id === id)?.name || result?.name || '订阅'; toast(`「${name}」已更新`); }
  catch (error) { state.subError = error.message; renderCurrentRoute(); }
  finally { state.refreshingSubs.delete(id); if (state.authenticated) renderCurrentRoute(); }
}
async function activateSubscription(id) {
  if (state.activatingSub) return;
  const target = (state.nodesData?.subscriptions || []).find((s) => s.id === id);
  state.activatingSub = id; state.subError = ''; renderCurrentRoute();
  try { await api.activateSubscription(id); state.nodeErrors.clear(); await refreshAll(); toast(`已切换到订阅「${target?.name || id}」`); }
  catch (error) { state.subError = error.message; renderCurrentRoute(); }
  finally { state.activatingSub = ''; if (state.authenticated) renderCurrentRoute(); }
}
function askDeleteSubscription(id, name) {
  state.pendingDelete = { id, name };
  confirmDialog.returnValue = '';
  confirmDialog.showModal();
}
async function deleteSubscription(id, name) {
  if (state.deletingSub) return;
  state.deletingSub = id; state.subError = ''; renderCurrentRoute();
  try { await api.deleteSubscription(id); await refreshAll(); toast(`已移除订阅「${name}」`); }
  catch (error) { state.subError = error.message; renderCurrentRoute(); }
  finally { state.deletingSub = ''; if (state.authenticated) renderCurrentRoute(); }
}
async function probeIp() {
  if (state.ipBusy) return;
  state.ipBusy = true; state.ipError = ''; renderCurrentRoute();
  try { state.ipResult = await api.diagnoseIp(); if (!state.ipResult?.ok) state.ipError = '公开数据源没有返回可用结果，请检查出口连通性后重试。'; }
  catch (error) { state.ipError = error.message; }
  finally { state.ipBusy = false; if (state.authenticated) renderCurrentRoute(); }
}
async function probeServices() {
  if (state.servicesBusy) return;
  state.servicesBusy = true; state.servicesError = ''; renderCurrentRoute();
  try { state.servicesResult = await api.diagnoseServices(); }
  catch (error) { state.servicesError = error.message; }
  finally { state.servicesBusy = false; if (state.authenticated) renderCurrentRoute(); }
}
async function probeAll() {
  if (state.ipBusy || state.servicesBusy) return;
  await Promise.allSettled([probeIp(), probeServices()]);
  if (state.route === '/diagnostics') toast('网络诊断已更新', state.ipError || state.servicesError ? 'error' : 'success');
}
async function copyText(value) {
  if (!value) return;
  try { await navigator.clipboard.writeText(value); toast('IP 地址已复制'); }
  catch {
    const area = document.createElement('textarea'); area.value = value; area.className = 'clipboard-helper'; document.body.append(area); area.select();
    const ok = document.execCommand('copy'); area.remove(); toast(ok ? 'IP 地址已复制' : '复制失败，请手动选择文本', ok ? 'success' : 'error');
  }
}

// ── Event binding and boot ──────────────────────────────────────────────────
root.addEventListener('submit', (event) => {
  if (event.target.matches('#login-form')) { handleLogin(event); return; }
  if (event.target.matches('#password-change-form')) { handlePasswordChange(event); return; }
  if (event.target.matches('#add-sub-form')) submitAddSubscription(event);
});
root.addEventListener('input', (event) => {
  const target = event.target;
  if (target.id === 'sub-name') state.subForm.name = target.value;
  if (target.id === 'sub-url') { state.subForm.url = target.value; target.setAttribute('aria-invalid', 'false'); const error = root.querySelector('#sub-form-error'); if (error) error.hidden = true; }
  if (target.id === 'password-new') updatePasswordRules(target.value);
  if (target.id === 'node-search') {
    state.nodeQuery = target.value;
    const result = root.querySelector('#nodes-results'); if (result) result.innerHTML = nodesResultsMarkup();
    const count = root.querySelector('#nodes-showing'); if (count) count.textContent = `显示 ${(state.nodesData?.nodes || []).filter(nodeMatches).length} / ${state.nodesData?.nodes?.length || 0}`;
  }
});
root.addEventListener('click', async (event) => {
  const routeLink = event.target.closest('[data-route]');
  if (routeLink && state.authenticated) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault(); navigate(routeLink.dataset.route); return;
  }
  const control = event.target.closest('[data-action]');
  if (!control) return;
  const action = control.dataset.action;
  if (action === 'retry-boot') { boot(); return; }
  if (action === 'toggle-password') {
    const input = root.querySelector(`#${CSS.escape(control.dataset.target)}`); if (!input) return;
    const show = input.type === 'password'; input.type = show ? 'text' : 'password'; control.innerHTML = icon(show ? 'eye-off' : 'eye'); control.setAttribute('aria-label', show ? '隐藏密码' : '显示密码'); return;
  }
  if (action === 'logout') { control.disabled = true; await handleLogout(); return; }
  if (action === 'cancel-password-change') { state.passwordError = ''; enterApp(); return; }
  if (action === 'change-password') { state.passwordError = ''; renderPasswordChange('voluntary'); return; }
  if (action === 'toggle-menu') { setMobileNav(!state.mobileNavOpen, { returnFocus: state.mobileNavOpen }); return; }
  if (action === 'close-menu') { state.mobileNavOpen = false; updateMobileMenu({ returnFocus: true }); return; }
  if (action === 'refresh-all') { state.dataError = ''; await refreshAll(); if (!state.dataError) toast('数据已刷新', 'info'); return; }
  if (action === 'map-mode') { state.mapMode = control.dataset.mode === 'china' ? 'china' : 'world'; localStorage.setItem('easynet-map', state.mapMode); renderCurrentRoute({ focusSelector: `[data-action="map-mode"][data-mode="${state.mapMode}"]` }); return; }
  if (action === 'select-node') { selectNode(control.dataset.name); return; }
  if (action === 'use-policy') { usePolicy(control.dataset.name); return; }
  if (action === 'delay-node') { delayNode(control.dataset.name); return; }
  if (action === 'delay-all') { delayAll(); return; }
  if (action === 'node-filter') { state.nodeFilter = control.dataset.filter || 'all'; renderCurrentRoute({ focusSelector: `[data-action="node-filter"][data-filter="${state.nodeFilter}"]` }); return; }
  if (action === 'clear-node-filter') { state.nodeQuery = ''; state.nodeFilter = 'all'; renderCurrentRoute({ focusSelector: '#node-search' }); return; }
  if (action === 'activate-sub') { activateSubscription(control.dataset.id); return; }
  if (action === 'refresh-sub') { refreshSubscription(control.dataset.id); return; }
  if (action === 'remove-sub') { const sub = (state.nodesData?.subscriptions || []).find((s) => s.id === control.dataset.id); if (sub) askDeleteSubscription(sub.id, sub.name); return; }
  if (action === 'dismiss-sub-error') { state.subError = ''; renderCurrentRoute(); return; }
  if (action === 'set-mode') { setMode(control.dataset.mode); return; }
  if (action === 'probe-ip') { probeIp(); return; }
  if (action === 'probe-services') { probeServices(); return; }
  if (action === 'probe-all') { probeAll(); return; }
  if (action === 'copy-ip') { copyText(control.dataset.value || ''); return; }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.mobileNavOpen) { event.preventDefault(); state.mobileNavOpen = false; updateMobileMenu({ returnFocus: true }); }
});
window.addEventListener('resize', () => { if (window.innerWidth > 920 && state.mobileNavOpen) { state.mobileNavOpen = false; updateMobileMenu(); } });
window.addEventListener('popstate', () => { if (!state.authenticated) return; state.route = parseRoute(location.pathname); state.mobileNavOpen = false; updateMobileMenu(); renderCurrentRoute(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.authenticated) refreshSummarySilently(); });
setUnauthorizedHandler(() => {
  if (!state.authenticated && state.passwordMode) { state.passwordMode = ''; } else if (!state.authenticated) return;
  state.authenticated = false; stopLive(); destroyChart(); state.mobileNavOpen = false; document.body.classList.remove('nav-open'); state.summary = null; state.nodesData = null; state.passwordMode = ''; renderLogin('登录状态已失效，请重新输入管理密码。');
});

async function boot() {
  applyTheme(); renderBoot();
  try {
    const result = await api.authStatus();
    state.booted = true;
    if (result?.authenticated) { if (result.mustChangePassword) renderPasswordChange('forced'); else enterApp(); }
    else renderLogin();
  } catch (error) { renderBootError(error.message); }
}
boot();
