import { ApiError, api, request, setUnauthorizedHandler } from './api.js';
import { TrafficChart } from './charts.js';
import {
  delayClass, escapeHtml, formatBytes, formatCount, formatDateTime, formatDelay, formatRateParts,
  formatToday, isDirect, monogram, nodeTypeLabel, policyLabel, routeLabel, timeAgo, toneIndex,
} from './format.js';

const root = document.getElementById('app');
const toastRegion = document.getElementById('toast-region');
const confirmDialog = document.getElementById('confirm-dialog');
const confirmAction = document.getElementById('confirm-dialog-action');
const confirmTitle = document.getElementById('confirm-title');
const confirmCopy = document.getElementById('confirm-copy');

const ROUTES = ['/', '/nodes', '/subscriptions', '/settings'];
const PAGE_META = {
  '/': { title: '概览', nav: '概览' },
  '/nodes': { title: '节点', nav: '节点' },
  '/subscriptions': { title: '订阅', nav: '订阅' },
  '/settings': { title: '设置', nav: '设置' },
};

// A compact monochrome E mark. The surrounding control keeps the contrast.
const BRAND_MARK = `
  <svg class="brand-logo" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
    <path d="M8 8.5h16M8 16h11M8 23.5h16" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="square"/>
  </svg>`;

function icon(name, extraClass = '') {
  return `<svg class="icon ${extraClass}" aria-hidden="true" focusable="false"><use href="#i-${name}"></use></svg>`;
}

function spinner() {
  return '<span class="spinner" aria-hidden="true"></span>';
}

function normalizeRoute(pathname) {
  const clean = pathname.replace(/\/+$/, '') || '/';
  return ROUTES.includes(clean) ? clean : '/';
}

const state = {
  authenticated: false,
  booted: false,
  route: normalizeRoute(window.location.pathname),
  theme: 'dark',
  mobileNavOpen: false,
  summary: null,
  summaryLoading: false,
  summaryError: null,
  summaryInFlight: false,
  summarySpin: false,
  nodes: null,
  nodesLoading: false,
  nodesError: null,
  traffic: { current: { up: 0, down: 0, upTotal: 0, downTotal: 0, ts: null }, history: [], live: false },
  streamConnected: false,
  loginBusy: false,
  loginError: null,
  mustChangePassword: false,
  passwordMode: null,
  passwordBusy: false,
  passwordError: null,
  nodeAction: null,
  delayingNode: new Set(),
  delayAll: false,
  modeBusy: null,
  modeError: null,
  subBusy: false,
  subForm: { name: '', url: '' },
  subFormError: null,
  refreshingSubs: new Set(),
  deletingSub: null,
  pendingDelete: null,
};

let chart = null;
let eventSource = null;
let pollTimer = null;
let toastCounter = 0;

function applyTheme() {
  document.documentElement.dataset.theme = 'dark';
  document.documentElement.style.colorScheme = 'dark';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', '#0d0d0d');
  chart?.schedule?.();
}

function toast(message, type = 'success') {
  toastCounter += 1;
  const id = toastCounter;
  const item = document.createElement('div');
  item.className = `toast toast-${type}`;
  item.dataset.toastId = String(id);
  const iconName = type === 'success' ? 'check' : type === 'error' ? 'alert' : 'info';
  item.innerHTML = `${icon(iconName)}<span></span>`;
  item.querySelector('span').textContent = message;
  while (toastRegion.children.length >= 3) toastRegion.firstElementChild?.remove();
  toastRegion.appendChild(item);
  window.setTimeout(() => {
    item.classList.add('is-leaving');
    window.setTimeout(() => item.remove(), 220);
  }, type === 'error' ? 6000 : 4200);
}

function showErrorBox(box, message) {
  if (!box) return;
  box.hidden = !message;
  const copy = box.querySelector('[data-error-copy]');
  if (copy) copy.textContent = message || '';
  if (box.id) {
    for (const control of box.closest('form')?.querySelectorAll('input') || []) {
      const describedBy = (control.getAttribute('aria-describedby') || '').split(/\s+/);
      if (describedBy.includes(box.id)) control.setAttribute('aria-invalid', message ? 'true' : 'false');
    }
  }
}

function setLoginBusy(busy) {
  state.loginBusy = busy;
  const form = root.querySelector('#login-form');
  if (!form) return;
  form.setAttribute('aria-busy', String(busy));
  const button = form.querySelector('button[type="submit"]');
  if (button) button.disabled = busy;
  const label = form.querySelector('[data-submit-label]');
  if (label) label.textContent = busy ? '正在验证…' : '登录';
  const dot = form.querySelector('.btn-spinner');
  if (dot) dot.hidden = !busy;
  const arrow = form.querySelector('.btn-arrow');
  if (arrow) arrow.hidden = busy;
}

function setPasswordBusy(busy) {
  state.passwordBusy = busy;
  const form = root.querySelector('#password-change-form');
  if (!form) return;
  form.setAttribute('aria-busy', String(busy));
  const button = form.querySelector('button[type="submit"]');
  if (button) button.disabled = busy;
  const label = form.querySelector('[data-submit-label]');
  if (label) label.textContent = busy ? '正在更新…' : state.passwordMode === 'forced' ? '更新密码并继续' : '更新密码';
  const dot = form.querySelector('.btn-spinner');
  if (dot) dot.hidden = !busy;
}

function setAddFormBusy(busy) {
  state.subBusy = busy;
  const form = root.querySelector('#add-sub-form');
  if (!form) return;
  form.setAttribute('aria-busy', String(busy));
  const button = form.querySelector('button[type="submit"]');
  if (button) button.disabled = busy;
  const label = form.querySelector('[data-submit-label]');
  if (label) label.textContent = busy ? '正在拉取节点…' : '添加订阅';
  const dot = form.querySelector('.btn-spinner');
  if (dot) dot.hidden = !busy;
  const plus = form.querySelector('.btn-plus');
  if (plus) plus.hidden = busy;
}

function renderBootError(message) {
  root.innerHTML = `
    <main class="center-state" id="main" tabindex="-1">
      <div class="center-card">
        <div class="center-symbol">${BRAND_MARK}</div>
        <p class="eyebrow">连接失败</p>
        <h1>未能连接 EasyNet 服务</h1>
        <p>${escapeHtml(message)}</p>
        <button class="btn btn-primary" type="button" data-action="retry-boot">${icon('refresh')}<span>重试</span></button>
      </div>
    </main>`;
}

function renderLogin(errorMessage = null) {
  state.authenticated = false;
  state.loginError = errorMessage;
  state.mobileNavOpen = false;
  document.body.classList.remove('nav-open');
  applyTheme();
  root.innerHTML = `
    <div class="login-page">
      <header class="login-header">
        <div class="brand brand-login" aria-label="EasyNet">
          <span class="brand-mark">${BRAND_MARK}</span>
          <span class="brand-word">EasyNet</span>
        </div>
        <span class="login-edition">mihomo console</span>
      </header>
      <main class="login-layout">
        <section class="login-panel" aria-labelledby="login-card-heading">
          <div class="login-card">
            <div class="login-card-top">
              <p class="eyebrow">本地控制台</p>
              <span class="login-lock">${icon('lock')}</span>
            </div>
            <h1 id="login-card-heading">登录 EasyNet</h1>
            <p class="login-intro">输入管理密码以访问 mihomo 控制台。</p>
            <form id="login-form" novalidate>
              <label class="field-label" for="login-password">管理密码</label>
              <div class="password-field">
                <input id="login-password" name="password" type="password" autocomplete="current-password" placeholder="输入管理密码" required aria-describedby="login-error login-hint" ${state.loginBusy ? 'disabled' : ''}>
                <button class="field-action" type="button" data-action="toggle-password" aria-label="显示密码" title="显示或隐藏密码">${icon('eye')}</button>
              </div>
              <div class="form-error" id="login-error" role="alert" ${state.loginError ? '' : 'hidden'}>
                ${icon('alert')}<span data-error-copy>${escapeHtml(state.loginError || '')}</span>
              </div>
              <p class="field-hint" id="login-hint">会话保存在 HttpOnly Cookie 中。</p>
              <button class="btn btn-primary btn-wide btn-large login-submit" type="submit">
                <span class="btn-spinner spinner" aria-hidden="true" hidden></span>
                <span data-submit-label>登录</span>
              </button>
            </form>
            <p class="login-foot"><span class="status-dot"></span>本地服务 · 仅密码验证</p>
          </div>
        </section>
      </main>
      <footer class="login-footer"><span>EasyNet © 2026</span><span>fnOS · self-hosted</span></footer>
    </div>`;
  applyTheme();
  const input = root.querySelector('#login-password');
  if (input) input.focus({ preventScroll: true });
}

function renderPasswordChange({ voluntary = false, errorMessage = null } = {}) {
  state.authenticated = true;
  state.mustChangePassword = !voluntary;
  state.passwordMode = voluntary ? 'voluntary' : 'forced';
  state.passwordBusy = false;
  state.passwordError = errorMessage;
  state.mobileNavOpen = false;
  document.body.classList.remove('nav-open');
  applyTheme();
  root.innerHTML = `
    <div class="login-page">
      <header class="login-header">
        <div class="brand brand-login" aria-label="EasyNet">
          <span class="brand-mark">${BRAND_MARK}</span>
          <span class="brand-word">EasyNet</span>
        </div>
        <span class="login-edition">mihomo console</span>
      </header>
      <main class="login-layout">
        <section class="login-panel password-panel" aria-labelledby="password-card-heading">
          <div class="login-card">
            <div class="login-card-top">
              <p class="eyebrow">${voluntary ? '账户安全' : '首次登录 · 安全设置'}</p>
              <span class="login-lock">${icon('lock')}</span>
            </div>
            <h1 id="password-card-heading">${voluntary ? '修改管理密码' : '设置新的管理密码'}</h1>
            <p class="login-intro">${voluntary ? '验证当前密码后设置新密码，其他已登录会话将失效。' : '初始密码仅用于首次登录。请先验证当前密码，再设置新的管理密码。'}</p>
            <form id="password-change-form" novalidate>
              <div class="password-form-field">
                <label class="field-label" for="password-current">当前密码</label>
                <div class="password-field">
                  <input id="password-current" name="current-password" type="password" autocomplete="current-password" placeholder="输入当前管理密码" required maxlength="128" spellcheck="false" aria-describedby="password-form-error" ${state.passwordBusy ? 'disabled' : ''}>
                  <button class="field-action" type="button" data-action="toggle-password" data-target="password-current" aria-label="显示当前密码" title="显示或隐藏密码">${icon('eye')}</button>
                </div>
              </div>
              <div class="password-form-field">
                <label class="field-label" for="password-new">新密码</label>
                <div class="password-field">
                  <input id="password-new" name="new-password" type="password" autocomplete="new-password" placeholder="设置新的管理密码" required minlength="8" maxlength="128" spellcheck="false" aria-describedby="password-new-hint password-form-error" ${state.passwordBusy ? 'disabled' : ''}>
                  <button class="field-action" type="button" data-action="toggle-password" data-target="password-new" aria-label="显示新密码" title="显示或隐藏密码">${icon('eye')}</button>
                </div>
                <p class="field-hint" id="password-new-hint">至少 8 个字符，且与当前密码不同。</p>
              </div>
              <div class="password-form-field">
                <label class="field-label" for="password-confirm">确认新密码</label>
                <div class="password-field">
                  <input id="password-confirm" name="confirm-password" type="password" autocomplete="new-password" placeholder="再次输入新密码" required maxlength="128" spellcheck="false" aria-describedby="password-form-error" ${state.passwordBusy ? 'disabled' : ''}>
                  <button class="field-action" type="button" data-action="toggle-password" data-target="password-confirm" aria-label="显示确认密码" title="显示或隐藏密码">${icon('eye')}</button>
                </div>
              </div>
              <div class="form-error" id="password-form-error" role="alert" ${state.passwordError ? '' : 'hidden'}>
                ${icon('alert')}<span data-error-copy>${escapeHtml(state.passwordError || '')}</span>
              </div>
              <button class="btn btn-primary btn-wide btn-large password-submit" type="submit">
                <span class="btn-spinner spinner" aria-hidden="true" hidden></span>
                <span data-submit-label>${voluntary ? '更新密码' : '更新密码并继续'}</span>
              </button>
            </form>
            ${voluntary
              ? `<button class="btn btn-quiet btn-wide password-secondary" type="button" data-action="cancel-password-change">返回控制台</button>`
              : `<div class="login-foot password-foot"><span class="status-dot"></span><span>更新后进入控制台</span><button class="password-signout" type="button" data-action="logout">退出登录</button></div>`}
          </div>
        </section>
      </main>
      <footer class="login-footer"><span>EasyNet © 2026</span><span>fnOS · self-hosted</span></footer>
    </div>`;
  applyTheme();
  const input = root.querySelector('#password-current');
  if (input) input.focus({ preventScroll: true });
}

async function handleLogin() {
  if (state.loginBusy) return;
  const input = root.querySelector('#login-password');
  const errorBox = root.querySelector('#login-error');
  if (!input) return;
  const password = input.value;
  if (!password) {
    state.loginError = '请输入管理密码。';
    showErrorBox(errorBox, state.loginError);
    input.focus();
    return;
  }
  state.loginError = null;
  showErrorBox(errorBox, '');
  setLoginBusy(true);
  try {
    const result = await api.login(password);
    input.value = '';
    state.authenticated = true;
    if (result.mustChangePassword) {
      renderPasswordChange();
      return;
    }
    enterApp();
  } catch (error) {
    state.loginError = error.message;
    showErrorBox(errorBox, state.loginError);
    input.value = '';
    input.focus();
    setLoginBusy(false);
  }
}

async function handlePasswordChange() {
  if (state.passwordBusy) return;
  const form = root.querySelector('#password-change-form');
  const currentInput = root.querySelector('#password-current');
  const newInput = root.querySelector('#password-new');
  const confirmInput = root.querySelector('#password-confirm');
  const errorBox = root.querySelector('#password-form-error');
  if (!form || !currentInput || !newInput || !confirmInput) return;
  const currentPassword = currentInput.value;
  const newPassword = newInput.value;
  const confirmation = confirmInput.value;
  const fail = (message, field) => {
    state.passwordError = message;
    showErrorBox(errorBox, message);
    field?.focus();
  };
  if (!currentPassword) return fail('请输入当前密码。', currentInput);
  if (!newPassword) return fail('请输入新密码。', newInput);
  const length = [...newPassword].length;
  if (length < 8) return fail('新密码至少需要 8 个字符。', newInput);
  if (length > 128) return fail('新密码最多 128 个字符。', newInput);
  if (!newPassword.trim()) return fail('新密码需至少包含一个非空白字符。', newInput);
  if (newPassword === currentPassword) return fail('新密码需与当前密码不同。', newInput);
  if (newPassword === 'admin') return fail('新密码需与初始密码不同。', newInput);
  if (!confirmation) return fail('请再次输入新密码。', confirmInput);
  if (confirmation !== newPassword) return fail('两次输入的新密码不一致。', confirmInput);
  state.passwordError = null;
  showErrorBox(errorBox, '');
  setPasswordBusy(true);
  try {
    await api.changePassword(currentPassword, newPassword);
    state.passwordBusy = false;
    state.passwordMode = null;
    state.mustChangePassword = false;
    enterApp();
    toast('管理密码已更新。', 'success');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      state.authenticated = false;
      stopLive();
      destroyChart();
      state.summary = null;
      state.nodes = null;
      renderLogin('登录状态已失效，请重新输入管理密码。');
      return;
    }
    setPasswordBusy(false);
    state.passwordError = error.message;
    showErrorBox(errorBox, state.passwordError);
    if (error.code === 'INVALID_CURRENT_PASSWORD') {
      currentInput.value = '';
      currentInput.focus();
    } else if (error.code === 'WEAK_PASSWORD' || error.code === 'PASSWORD_UNCHANGED') {
      newInput.focus();
      newInput.select();
    }
  }
}

function renderShell() {
  state.mobileNavOpen = false;
  document.body.classList.remove('nav-open');
  root.innerHTML = `
    <div class="app-shell">
      <aside class="sidebar">
        <a class="brand" href="/" data-route="/" aria-label="EasyNet 概览">
          <span class="brand-mark">${BRAND_MARK}</span>
          <span class="brand-copy"><span class="brand-word">EasyNet</span><small>mihomo</small></span>
        </a>
        <nav class="side-nav" aria-label="主要导航">
          <p class="nav-caption">管理</p>
          ${navLink('/', 'overview', '概览')}
          ${navLink('/nodes', 'nodes', '节点')}
          ${navLink('/subscriptions', 'subs', '订阅')}
          ${navLink('/settings', 'settings', '设置')}
        </nav>
        <div class="sidebar-bottom">
          <div class="sidebar-core" data-bind="sidebar-core">
            <i class="status-dot"></i>
            <span><small>mihomo 核心</small><strong data-bind="core-text">正在读取</strong></span>
          </div>
          <button class="sidebar-logout" type="button" data-action="logout">${icon('logout')}<span>退出登录</span></button>
        </div>
      </aside>
      <header class="mobile-bar">
        <a class="brand brand-mobile" href="/" data-route="/" aria-label="EasyNet 概览">
          <span class="brand-mark">${BRAND_MARK}</span>
          <span class="brand-word">EasyNet</span>
        </a>
        <div class="mobile-actions">
          <button class="icon-btn top-refresh" type="button" data-action="refresh-summary" aria-label="刷新数据" title="刷新数据">${icon('refresh')}</button>
          <button class="icon-btn menu-toggle" type="button" data-action="toggle-menu" aria-controls="mobile-navigation" aria-expanded="false" aria-label="打开导航菜单" title="打开导航菜单"><span class="menu-glyph" aria-hidden="true"><i></i><i></i></span></button>
        </div>
      </header>
      <nav id="mobile-navigation" class="mobile-nav" aria-label="移动端导航" hidden>
        <div class="mobile-nav-main">
          <p class="mobile-nav-caption">管理</p>
          <div class="mobile-nav-links">
            ${navLink('/', 'overview', '概览', true)}
            ${navLink('/nodes', 'nodes', '节点', true)}
            ${navLink('/subscriptions', 'subs', '订阅', true)}
            ${navLink('/settings', 'settings', '设置', true)}
          </div>
        </div>
        <div class="mobile-nav-bottom">
          <div class="sidebar-core mobile-core" data-bind="sidebar-core">
            <i class="status-dot"></i>
            <span><small>mihomo 核心</small><strong data-bind="core-text">正在读取</strong></span>
          </div>
          <button class="btn btn-soft btn-wide mobile-logout" type="button" data-action="logout">${icon('logout')}<span>退出登录</span></button>
        </div>
      </nav>
      <main id="main" class="main-content" tabindex="-1"></main>
    </div>`;
  applyTheme();
  updateNav();
  updateMobileMenu();
}

function navLink(path, iconName, label, mobile = false) {
  return `<a class="nav-item${mobile ? ' mobile-link' : ''}" href="${path}" data-route="${path}">${icon(iconName, 'nav-icon')}<span class="nav-label">${label}</span></a>`;
}

function updateMobileMenu({ returnFocus = false } = {}) {
  const shell = root.querySelector('.app-shell');
  if (!shell) return;
  const open = Boolean(state.mobileNavOpen);
  const drawer = root.querySelector('#mobile-navigation');
  const button = root.querySelector('[data-action="toggle-menu"]');
  shell.classList.toggle('menu-open', open);
  if (drawer) drawer.hidden = !open;
  document.body.classList.toggle('nav-open', open);
  if (button) {
    button.classList.toggle('is-open', open);
    button.setAttribute('aria-expanded', String(open));
    const label = open ? '关闭导航菜单' : '打开导航菜单';
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
  }
  if (!open && returnFocus) button?.focus({ preventScroll: true });
}

function setMobileNav(open, { returnFocus = false } = {}) {
  if (!root.querySelector('.app-shell')) return;
  state.mobileNavOpen = Boolean(open);
  updateMobileMenu({ returnFocus });
  if (state.mobileNavOpen) root.querySelector('#mobile-navigation .mobile-link')?.focus({ preventScroll: true });
}

function updateNav() {
  for (const link of root.querySelectorAll('a[data-route]')) {
    if (link.classList.contains('nav-item')) {
      if (link.dataset.route === state.route) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }
}

function pageHead({ eyebrow, title, subtitle, side = '' }) {
  return `
    <header class="page-head">
      <div class="page-head-copy">
        <p class="eyebrow">${eyebrow}</p>
        <h1>${title}</h1>
        <p class="page-subtitle">${subtitle}</p>
      </div>
      ${side ? `<div class="page-head-side">${side}</div>` : ''}
    </header>`;
}

function corePill(s) {
  const online = Boolean(s?.core?.online);
  return `
    <div class="core-pill ${online ? 'is-online' : 'is-offline'}" data-bind="core-pill">
      <i class="status-dot"></i><span data-bind="core-text">${online ? '核心在线' : '核心离线'}</span>
    </div>`;
}

function refreshButton(busy = false) {
  return `<button class="icon-btn surf" type="button" data-action="refresh-summary" aria-label="刷新概览数据" title="刷新概览数据" ${busy ? 'disabled' : ''}>${busy ? spinner() : icon('refresh')}</button>`;
}

function errorPanel(title, message, action, label) {
  return `
    <section class="error-panel" role="alert">
      <div class="error-symbol">${icon('alert')}</div>
      <div><h2>${title}</h2><p>${escapeHtml(message)}</p></div>
      <button class="btn btn-soft" type="button" data-action="${action}">${icon('refresh')}${label}</button>
    </section>`;
}

function skeletonCard(className) {
  return `<div class="skeleton-card ${className}" aria-hidden="true"><span class="sk sk-small"></span><span class="sk sk-large"></span><span class="sk sk-line"></span><span class="sk sk-line short"></span></div>`;
}

// ── Overview ────────────────────────────────────────────────────────────────

function templateOverview() {
  if (!state.summary) {
    const head = pageHead({ eyebrow: '控制台 / 概览', title: '概览', subtitle: '正在读取代理状态与实时流量…' });
    if (state.summaryError) {
      return `<div class="page">${head}${errorPanel('状态读取失败', state.summaryError, 'refresh-summary', '重试')}</div>`;
    }
    return `<div class="page">${head}<div class="overview-skeleton"><div class="metric-grid">${skeletonCard('')}${skeletonCard('')}${skeletonCard('')}${skeletonCard('')}</div>${skeletonCard('sk-speed')}${skeletonCard('sk-route')}</div></div>`;
  }
  const s = state.summary;
  const online = Boolean(s.core.online);
  const subs = s.subscriptions || [];
  const nodes = s.nodes || [];
  const selected = s.selected || 'DIRECT';
  const selectedBy = s.selectedBy || selected;
  const direct = isDirect(selected);
  const selectedNode = nodes.find((node) => node.name === selected) || null;
  const modeLabel = s.mode === 'tun' ? '虚拟网卡 TUN' : '规则代理 Proxy';
  const delay = formatDelay(s.selectedDelay);
  const selectedType = direct ? '直连互联网' : nodeTypeLabel(selectedNode?.type);
  const policyInfo = selectedBy !== selected
    ? `由策略组「${selectedBy}」自动选择`
    : direct ? '直连模式' : '手动选择';
  const live = trafficBadge();
  const head = pageHead({
    eyebrow: '控制台 / 概览',
    title: '概览',
    subtitle: '查看 mihomo 的运行状态、实时流量与当前出口。',
    side: `${corePill(s)}${refreshButton(state.summarySpin)}`,
  });
  return `
    <div class="page page-overview">
      ${head}
      <div class="metric-grid" aria-label="实时指标">
        <article class="metric-card console-card">
          <div class="metric-head"><span>下载速度</span>${icon('download')}</div>
          <div class="metric-value"><span data-bind="speed-down">0.0</span><small data-bind="speed-down-unit">KB/s</small></div>
        </article>
        <article class="metric-card console-card">
          <div class="metric-head"><span>上传速度</span>${icon('upload')}</div>
          <div class="metric-value"><span data-bind="speed-up">0.0</span><small data-bind="speed-up-unit">KB/s</small></div>
        </article>
        <article class="metric-card console-card">
          <div class="metric-head"><span>活跃连接</span>${icon('activity')}</div>
          <div class="metric-value"><span data-bind="stat-connections">0</span><small>个</small></div>
        </article>
        <article class="metric-card console-card">
          <div class="metric-head"><span>当前延迟</span>${icon('bolt')}</div>
          <div class="metric-value ${delay ? '' : 'is-muted'}">${delay || '—'}</div>
        </article>
      </div>

      <div class="overview-grid">
        <section class="speed-card console-card" aria-labelledby="speed-heading">
          <header class="card-header">
            <div class="card-title-group"><h2 id="speed-heading">实时流量</h2><p>最近 90 秒 · 下行 / 上行</p></div>
            <span class="live-badge" data-bind="traffic-live" data-state="${live.state}"><i></i><span>${live.text}</span></span>
          </header>
          <div class="chart-shell">
            <canvas id="traffic-canvas" role="img" aria-label="实时流量曲线，等待采样数据"></canvas>
            <div class="chart-tip" hidden></div>
          </div>
          <footer class="traffic-totals">
            <div><span>累计下载</span><strong data-bind="stat-download">0 B</strong></div>
            <div><span>累计上传</span><strong data-bind="stat-upload">0 B</strong></div>
          </footer>
        </section>

        <section class="route-card console-card" aria-labelledby="route-heading">
          <header class="card-header">
            <h2 id="route-heading">当前出口</h2>
            <span class="route-state ${online ? 'is-on' : ''}"><i></i>${online ? '运行中' : '核心离线'}</span>
          </header>
          <div class="route-main">
            <p class="route-policy">${escapeHtml(policyInfo)}</p>
            <div class="route-name">${escapeHtml(routeLabel(selected))}</div>
            <p class="route-description">${escapeHtml(selectedType)}${direct ? '，流量不经过代理节点。' : '，流量由当前出口转发。'}</p>
          </div>
          <dl class="route-meta">
            <div><dt>分流模式</dt><dd>${modeLabel}</dd></div>
            <div><dt>已加载节点</dt><dd>${formatCount(nodes.length)} 条</dd></div>
          </dl>
          <a class="btn btn-soft btn-wide route-action" href="/nodes" data-route="/nodes"><span>${direct ? '查看节点' : '管理节点'}</span>${icon('arrow')}</a>
        </section>
      </div>

      <div class="overview-bottom">
        <section class="console-card routes-panel" aria-labelledby="quick-routes-heading">
          <header class="card-header">
            <div class="card-title-group"><h2 id="quick-routes-heading">已加载节点</h2><p>${nodes.length > 0 ? '优先显示当前出口与最近使用的节点。' : '从订阅中拉取的代理节点。'}</p></div>
            <a class="text-link" href="/nodes" data-route="/nodes">全部节点 ${icon('arrow')}</a>
          </header>
          ${nodes.length > 0 ? `
            <div class="mini-routes">
              ${[...nodes].sort((a, b) => Number(b.selected) - Number(a.selected)).slice(0, 3).map((node) => {
                const provider = subs.find((sub) => sub.id === node.providerId);
                const d = formatDelay(node.delay);
                const busy = state.nodeAction === node.name;
                return `<button class="mini-route ${node.selected ? 'is-active' : ''}" type="button" data-action="select-node" data-name="${escapeHtml(node.name)}" aria-pressed="${node.selected}" ${node.selected || busy ? 'disabled' : ''}>
                  <span class="node-avatar">${escapeHtml(monogram(node.name))}</span>
                  <span class="mini-route-copy"><strong>${escapeHtml(node.name)}</strong><small>${escapeHtml(provider?.name || nodeTypeLabel(node.type))}</small></span>
                  <span class="mini-route-tail">${busy ? spinner() : node.selected ? `${icon('check')}<span>当前</span>` : `<span class="delay-text ${delayClass(node.delay)}">${d || '待测'}</span>${icon('chevron')}`}</span>
                </button>`;
              }).join('')}
            </div>
            ${nodes.length > 3 ? `<p class="panel-footnote">另有 ${nodes.length - 3} 个节点，可在节点页查看。</p>` : ''}
          ` : `<div class="inline-empty"><span class="inline-empty-icon">${icon('nodes')}</span><div><strong>暂无节点</strong><p>请先添加订阅并成功拉取节点。</p></div><a class="btn btn-soft btn-small" href="/subscriptions" data-route="/subscriptions">添加订阅</a></div>`}
        </section>

        <section class="console-card system-panel" aria-labelledby="system-heading">
          <header class="card-header"><h2 id="system-heading">运行信息</h2><span class="system-badge">${icon('chip')}<span>MIHOMO</span></span></header>
          <dl class="core-facts">
            <div><dt>核心版本</dt><dd>${online ? `mihomo ${escapeHtml(s.core.version || '')}` : '离线'}</dd></div>
            <div><dt>运行模式</dt><dd>${modeLabel}</dd></div>
            <div><dt>分流规则</dt><dd>规则模式 · 私网直连</dd></div>
            <div><dt>控制接口</dt><dd>127.0.0.1 · Bearer 鉴权</dd></div>
            <div><dt>订阅数量</dt><dd>${formatCount(subs.length)} 个</dd></div>
          </dl>
        </section>
      </div>
    </div>`;
}

// ── Nodes ───────────────────────────────────────────────────────────────────

function templateNodes() {
  const head = pageHead({
    eyebrow: '控制台 / 节点',
    title: '节点',
    subtitle: '查看可用线路，选择当前出口或测试延迟。',
    side: state.nodes ? corePill({ core: state.nodes.core }) : '',
  });
  if (!state.nodes) {
    if (state.nodesError) return `<div class="page">${head}${errorPanel('节点列表读取失败', state.nodesError, 'retry-nodes', '重试')}</div>`;
    return `<div class="page">${head}<div class="overview-skeleton">${skeletonCard('sk-banner')}<div class="sk-node-grid">${skeletonCard('')}${skeletonCard('')}${skeletonCard('')}</div></div></div>`;
  }
  const data = state.nodes;
  const nodes = data.nodes || [];
  const subs = data.subscriptions || [];
  const groups = data.groups || [];
  const selected = data.selected || 'DIRECT';
  const selectedBy = data.selectedBy || selected;
  const selector = groups.find((group) => group.name === '节点选择');
  const autoGroups = groups.filter((group) => group.type === 'URLTest' || group.type === 'Fallback');
  const selectedIsPolicy = selectedBy !== selected;
  const aliveCount = nodes.filter((node) => node.alive).length;
  return `
    <div class="page page-nodes">
      ${head}
      <section class="route-banner console-card">
        <div class="route-banner-copy">
          <p class="section-kicker">当前出口</p>
          <h2>${escapeHtml(routeLabel(selected))}</h2>
          <p>${selectedIsPolicy ? `由策略组「${escapeHtml(selectedBy)}」自动选择` : selected === 'DIRECT' ? '当前直接使用本地网络' : '手动选择，可在下方切换节点'}</p>
        </div>
        <div class="route-banner-policy">
          ${autoGroups.length > 0 ? `
            <span class="policy-label">自动策略</span>
            <div class="policy-switch" role="group" aria-label="自动选路策略">
              ${autoGroups.map((group) => `<button type="button" class="policy-chip ${selectedBy === group.name ? 'is-active' : ''}" data-action="select-node" data-name="${escapeHtml(group.name)}" aria-pressed="${selectedBy === group.name}" ${state.nodeAction ? 'disabled' : ''}>${state.nodeAction === group.name ? spinner() : icon(group.type === 'URLTest' ? 'spark' : 'shield')}<span>${group.type === 'URLTest' ? '自动择优' : '故障转移'}</span></button>`).join('')}
            </div>` : '<span class="policy-label">自动策略</span><p class="policy-empty">添加订阅后可启用自动择优与故障转移。</p>'}
        </div>
        <div class="route-banner-actions">
          <button class="btn btn-primary" type="button" data-action="delay-all" ${state.delayAll || nodes.length === 0 || Boolean(state.nodeAction) ? 'disabled' : ''}>
            ${state.delayAll ? spinner() : icon('bolt')}<span>${state.delayAll ? '正在测速…' : '测试全部延迟'}</span>
          </button>
        </div>
      </section>

      ${state.nodesError ? `<div class="form-error action-error" role="alert" tabindex="-1">${icon('alert')}<span data-error-copy>${escapeHtml(state.nodesError)}</span></div>` : ''}

      <div class="nodes-overview">
        <span><i class="legend-dot is-active"></i>共 ${formatCount(nodes.length)} 个节点</span>
        <span><i class="legend-dot is-alive"></i>${formatCount(aliveCount)} 个有响应</span>
        <span><i class="legend-dot is-idle"></i>${formatCount(Math.max(0, nodes.length - aliveCount))} 个待确认</span>
        ${selector?.all?.length ? `<span class="nodes-overview-tail">节点选择：${escapeHtml(selector.all.filter((v, i, a) => a.indexOf(v) === i).length)} 个选项</span>` : ''}
      </div>

      ${nodes.length === 0 ? `
        <section class="big-empty console-card">
          <span class="big-empty-icon" aria-hidden="true">${icon('nodes')}</span>
          <h2>暂无可用节点</h2>
          <p>${subs.length === 0 ? '添加订阅后，mihomo 会拉取节点并显示在这里。' : '订阅已保存，但当前没有读到节点。请在订阅页更新后重试。'}</p>
          <a class="btn btn-primary" href="/subscriptions" data-route="/subscriptions">${subs.length === 0 ? '添加订阅' : '查看订阅'}${icon('arrow')}</a>
        </section>` : `
        <div class="node-grid">
          ${nodes.map((node) => {
            const provider = subs.find((sub) => sub.id === node.providerId);
            const selectedNode = node.selected;
            const busySelect = state.nodeAction === node.name;
            const busyDelay = state.delayingNode.has(node.name);
            const delayText = formatDelay(node.delay);
            return `<article class="node-card console-card ${selectedNode ? 'is-selected' : ''}">
              <div class="node-card-head">
                <span class="node-avatar">${escapeHtml(monogram(node.name))}</span>
                <div class="node-title"><h3 title="${escapeHtml(node.name)}">${escapeHtml(node.name)}</h3><p>${escapeHtml(nodeTypeLabel(node.type))} <span>·</span> ${escapeHtml(provider?.name || '未知来源')}</p></div>
                ${selectedNode ? `<span class="selected-badge">${icon('check')}当前出口</span>` : ''}
              </div>
              <dl class="node-card-metrics">
                <div><dt>延迟</dt><dd><span class="delay-badge ${delayClass(node.delay)}">${delayText || (node.alive ? '待测' : '—')}</span></dd></div>
                <div><dt>探测结果</dt><dd><span class="alive-label ${node.alive ? 'is-good' : ''}"><i></i>${node.alive ? '有响应' : '无响应'}</span></dd></div>
              </dl>
              <div class="node-card-actions">
                <button class="btn ${selectedNode ? 'btn-selected' : 'btn-ink'}" type="button" data-action="select-node" data-name="${escapeHtml(node.name)}" ${selectedNode || busySelect || Boolean(state.nodeAction) ? 'disabled' : ''}>
                  ${busySelect ? spinner() : icon(selectedNode ? 'check' : 'arrow')}<span>${selectedNode ? '正在使用' : busySelect ? '切换中…' : '设为出口'}</span>
                </button>
                <button class="btn btn-quiet btn-icon-label" type="button" data-action="delay-node" data-name="${escapeHtml(node.name)}" aria-label="测试 ${escapeHtml(node.name)} 的延迟" ${busyDelay || state.delayAll ? 'disabled' : ''}>
                  ${busyDelay ? spinner() : icon('activity')}<span>测速</span>
                </button>
              </div>
            </article>`;
          }).join('')}
        </div>`}
    </div>`;
}

// ── Subscriptions ───────────────────────────────────────────────────────────

function templateSubscriptions() {
  const head = pageHead({
    eyebrow: '控制台 / 订阅',
    title: '订阅',
    subtitle: '添加与管理 mihomo 订阅源，更新后自动拉取节点。',
    side: state.summary ? corePill(state.summary) : '',
  });
  const subs = state.summary?.subscriptions || [];
  return `
    <div class="page page-subs">
      ${head}
      <div class="subscribe-layout">
        <section class="subscribe-card console-card" aria-labelledby="add-sub-heading">
          <header class="subscribe-heading">
            <h2 id="add-sub-heading">添加订阅</h2>
            <p>通过订阅地址拉取节点。首次更新可能需要几秒。</p>
          </header>
          <form id="add-sub-form" novalidate>
            <div class="field-row">
              <div class="form-field">
                <label class="field-label" for="sub-name">订阅名称 <small>选填</small></label>
                <input class="text-input" id="sub-name" name="sub-name" type="text" maxlength="48" autocomplete="off" placeholder="例如：主订阅" value="${escapeHtml(state.subForm.name)}">
              </div>
              <div class="form-field">
                <label class="field-label" for="sub-url">订阅地址</label>
                <div class="url-input-wrap"><input class="text-input" id="sub-url" name="sub-url" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://example.com/subscribe?token=…" value="${escapeHtml(state.subForm.url)}" required aria-describedby="sub-url-hint sub-form-error"></div>
              </div>
            </div>
            <p class="field-hint" id="sub-url-hint">支持 http:// 或 https:// 开头的 Clash / mihomo 订阅及常见分享链接。</p>
            <div class="form-error" id="sub-form-error" role="alert" ${state.subFormError ? '' : 'hidden'}>${icon('alert')}<span data-error-copy>${escapeHtml(state.subFormError || '')}</span></div>
            <div class="subscribe-actions">
              <button class="btn btn-primary btn-large" type="submit">
                <span class="btn-spinner spinner" aria-hidden="true" hidden></span>
                ${icon('plus', 'btn-plus')}
                <span data-submit-label>添加订阅</span>
              </button>
              <span class="submit-note">${icon('lock')}完整地址仅保存在服务器端</span>
            </div>
          </form>
        </section>
        <aside class="privacy-card console-card" aria-label="订阅存储说明">
          <header class="privacy-heading">${icon('shield')}<h2>本地存储</h2></header>
          <p>订阅地址仅保存在服务器配置中，列表只显示域名。</p>
          <dl class="privacy-facts">
            <div><dt>保存位置</dt><dd>/config/providers</dd></div>
            <div><dt>页面显示</dt><dd>域名、节点数与更新时间</dd></div>
          </dl>
        </aside>
      </div>

      <div class="subsection-head">
        <div><h2>已添加的订阅 <span class="count-badge">${formatCount(subs.length)}</span></h2><p>更新后将重新拉取节点。</p></div>
      </div>

      ${subs.length === 0 ? `
        <section class="empty-subscriptions console-card">
          <span class="empty-sub-icon" aria-hidden="true">${icon('subs')}</span>
          <div><h3>暂无订阅</h3><p>添加订阅后，拉取的节点会显示在节点页。</p></div>
        </section>` : `
        <div class="subscription-list">
          ${subs.map((sub, index) => {
            const refreshing = state.refreshingSubs.has(sub.id);
            const deleting = state.deletingSub === sub.id;
            return `<article class="sub-card console-card ${sub.ready ? '' : 'is-pending'}">
              <div class="sub-index">${String(index + 1).padStart(2, '0')}</div>
              <div class="sub-main">
                <div class="sub-title-row"><h3>${escapeHtml(sub.name)}</h3><span class="ready-pill ${sub.ready ? 'is-ready' : ''}"><i></i>${sub.ready ? '已就绪' : '等待节点'}</span></div>
                <p class="sub-host">${icon('globe')}<span>${escapeHtml(sub.host)}</span></p>
                <div class="sub-facts">
                  <span><strong>${formatCount(sub.nodes)}</strong> 个节点</span>
                  <span>${icon('clock')}<time datetime="${escapeHtml(sub.updatedAt || '')}" title="${escapeHtml(formatDateTime(sub.updatedAt))}">${timeAgo(sub.updatedAt)}</time></span>
                </div>
              </div>
              <div class="sub-actions">
                <button class="btn btn-soft btn-small" type="button" data-action="refresh-sub" data-id="${escapeHtml(sub.id)}" ${refreshing || deleting ? 'disabled' : ''}>${refreshing ? spinner() : icon('refresh')}<span>${refreshing ? '更新中…' : '更新'}</span></button>
                <button class="icon-btn soft danger-hover" type="button" data-action="remove-sub" data-id="${escapeHtml(sub.id)}" aria-label="移除订阅 ${escapeHtml(sub.name)}" title="移除订阅" ${deleting ? 'disabled' : ''}>${deleting ? spinner() : icon('trash')}</button>
              </div>
            </article>`;
          }).join('')}
        </div>`}
    </div>`;
}

// ── Settings ────────────────────────────────────────────────────────────────

function templateSettings() {
  const s = state.summary;
  const mode = s?.mode || 'proxy';
  const online = Boolean(s?.core?.online);
  const head = pageHead({
    eyebrow: '控制台 / 设置',
    title: '设置',
    subtitle: '调整代理模式，查看 mihomo 核心与当前会话。',
    side: s ? corePill(s) : '',
  });
  const modeData = [
    { id: 'proxy', icon: 'globe', title: '规则代理', code: 'Proxy', description: '只代理主动使用本地 7890 端口的应用，支持 HTTP / SOCKS5。', meta: 'MIXED PORT · 7890' },
    { id: 'tun', icon: 'chip', title: '虚拟网卡', code: 'TUN', description: '创建虚拟网卡，按规则透明接管本机流量。', meta: 'VIRTUAL INTERFACE · TUN' },
  ];
  return `
    <div class="page page-settings">
      ${head}
      <div class="settings-layout">
        <section class="settings-panel mode-panel console-card" aria-labelledby="mode-heading">
          <header class="card-header">
            <div class="card-title-group"><h2 id="mode-heading">代理模式</h2><p>选择 mihomo 的流量接管方式，切换实时生效；失败时自动恢复。</p></div>
            <span class="settings-tag">${icon('tune')}<span>运行配置</span></span>
          </header>
          <div class="mode-options">
            ${modeData.map((item) => {
              const current = mode === item.id;
              const busy = state.modeBusy === item.id;
              return `<button class="mode-choice ${current ? 'is-current' : ''}" type="button" data-action="set-mode" data-mode="${item.id}" ${state.modeBusy || current ? 'disabled' : ''} aria-pressed="${current}">
                <span class="mode-glyph">${busy ? spinner() : icon(item.icon)}</span>
                <span class="mode-copy"><span class="mode-title-row"><strong>${item.title}</strong><code>${item.code}</code></span><span class="mode-description">${item.description}</span><span class="mode-meta">${item.meta}</span></span>
                <span class="mode-mark">${current ? `${icon('check')}当前模式` : busy ? '正在切换…' : '切换到此模式'}</span>
              </button>`;
            }).join('')}
          </div>
          <p class="settings-note">${icon('info')}<span>虚拟网卡模式需要 Docker 的 NET_ADMIN 权限与 /dev/net/tun 设备。</span></p>
          ${state.modeError ? `<div class="form-error action-error" role="alert" tabindex="-1">${icon('alert')}<span data-error-copy>${escapeHtml(state.modeError)}</span></div>` : ''}
        </section>

        <div class="settings-columns">
          <section class="settings-panel about-panel console-card" aria-labelledby="about-heading">
            <header class="card-header"><h2 id="about-heading">核心与安全</h2><span class="settings-tag">${icon('chip')}<span>mihomo</span></span></header>
            <div class="core-identity">
              <span class="node-avatar">${icon('chip')}</span>
              <div><strong>${online ? `mihomo ${escapeHtml(s.core.version || '')}` : '等待 mihomo'}</strong><span class="core-state ${online ? 'is-on' : ''}"><i></i>${online ? '核心在线' : '核心离线'}</span></div>
            </div>
            <dl class="settings-facts">
              <div><dt>当前模式</dt><dd>${mode === 'tun' ? '虚拟网卡 TUN' : '规则代理 Proxy'}${s?.tunnelReady ? ' · 已接管' : ''}</dd></div>
              <div><dt>控制接口</dt><dd><span>127.0.0.1 回环</span><span class="fact-tag">Bearer 鉴权</span></dd></div>
              <div><dt>面板登录</dt><dd><span class="fact-tag">HttpOnly Cookie</span><span class="fact-tag">SameSite=Lax</span></dd></div>
              <div><dt>订阅缓存</dt><dd><code>/config/providers</code></dd></div>
            </dl>
          </section>

          <section class="settings-panel account-panel console-card" aria-labelledby="account-heading">
            <header class="card-header"><h2 id="account-heading">当前会话</h2><span class="settings-tag">${icon('shield')}<span>本地访问</span></span></header>
            <p class="settings-lead">管理密码经加盐摘要保存在服务器。修改后，其他已登录会话将失效。</p>
            <div class="account-security">${icon('lock')}<div><strong>已通过管理密码验证</strong><span>会话凭据保存在 HttpOnly Cookie 中。</span></div></div>
            <div class="account-divider"></div>
            <div class="account-actions">
              <button class="btn btn-soft" type="button" data-action="change-password">${icon('lock')}<span>修改密码</span></button>
              <button class="btn btn-danger-soft" type="button" data-action="logout">${icon('logout')}<span>退出当前会话</span></button>
            </div>
          </section>
        </div>
      </div>
    </div>`;
}

// ── Traffic + dynamic values ────────────────────────────────────────────────

function trafficBadge() {
  if (!state.summary || !state.summary.core?.online) return { text: '核心离线', state: 'offline' };
  if (state.streamConnected && state.traffic.live) return { text: '实时采样', state: 'live' };
  if (state.streamConnected) return { text: '等待采样', state: 'waiting' };
  return { text: '正在连接', state: 'waiting' };
}

function updateDynamicUI() {
  updateTrafficUI();
  const online = Boolean(state.summary?.core?.online);
  for (const el of root.querySelectorAll('[data-bind="core-text"]')) el.textContent = online ? (el.closest('.sidebar-core') ? '在线' : '核心在线') : '核心离线';
  for (const el of root.querySelectorAll('.sidebar-core')) el.classList.toggle('is-offline', !online);
  for (const el of root.querySelectorAll('[data-bind="core-pill"]')) {
    el.classList.toggle('is-online', online);
    el.classList.toggle('is-offline', !online);
    const text = el.querySelector('[data-bind="core-text"]');
    if (text) text.textContent = online ? '核心在线' : '核心离线';
  }
}

function updateTrafficUI() {
  if (!state.authenticated) return;
  const current = state.traffic.current || {};
  const down = formatRateParts(current.down || 0);
  const up = formatRateParts(current.up || 0);
  const setText = (bind, value) => {
    for (const el of root.querySelectorAll(`[data-bind="${bind}"]`)) el.textContent = value;
  };
  setText('speed-down', down.value);
  setText('speed-down-unit', down.unit);
  setText('speed-up', up.value);
  setText('speed-up-unit', up.unit);

  const badge = trafficBadge();
  for (const el of root.querySelectorAll('[data-bind="traffic-live"]')) {
    el.dataset.state = badge.state;
    const text = el.querySelector('span');
    if (text) text.textContent = badge.text;
  }

  const s = state.summary;
  const live = current.ts ? current : s?.stats;
  if (live) {
    setText('stat-download', formatBytes(live.downTotal));
    setText('stat-upload', formatBytes(live.upTotal));
  }
  if (s?.stats) setText('stat-connections', formatCount(s.stats.connections));
}

// ── Data loading ────────────────────────────────────────────────────────────

async function refreshSummary({ silent = false } = {}) {
  if (state.summaryInFlight) return;
  state.summaryInFlight = true;
  if (silent) {
    // Keep the previous view visible while the periodic refresh is in flight.
  } else {
    state.summaryLoading = true;
    state.summaryError = null;
  }
  try {
    const data = await api.summary();
    if (!state.authenticated) return;
    state.summary = data;
    state.summaryError = null;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return;
    state.summaryError = error.message;
    if (state.summary) {
      state.summary = { ...state.summary, core: { online: false, version: null }, tunnelReady: false };
    }
  } finally {
    state.summaryInFlight = false;
    state.summaryLoading = false;
    state.summarySpin = false;
    if (state.authenticated) {
      if (silent) updateDynamicUI();
      else renderCurrentRoute();
    }
  }
}

async function fetchNodes() {
  if (state.nodesLoading) return;
  state.nodesLoading = true;
  state.nodesError = null;
  try {
    const data = await api.nodes();
    if (!state.authenticated) return;
    state.nodes = data;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return;
    state.nodesError = error.message;
  } finally {
    state.nodesLoading = false;
    if (state.authenticated && state.route === '/nodes') {
      renderCurrentRoute();
      if (state.nodesError) root.querySelector('.action-error')?.focus?.();
    }
  }
}

async function ensureRouteData() {
  if (state.route === '/nodes' && !state.nodes && !state.nodesLoading) fetchNodes();
}

// ── Rendering ───────────────────────────────────────────────────────────────

function destroyChart() {
  if (chart) chart.destroy();
  chart = null;
}

function renderCurrentRoute() {
  if (!state.authenticated) return;
  const main = root.querySelector('#main');
  if (!main) return;
  destroyChart();
  if (state.route === '/') main.innerHTML = templateOverview();
  else if (state.route === '/nodes') main.innerHTML = templateNodes();
  else if (state.route === '/subscriptions') main.innerHTML = templateSubscriptions();
  else main.innerHTML = templateSettings();
  updateNav();
  document.title = `${PAGE_META[state.route].title} · EasyNet`;
  const canvas = main.querySelector('#traffic-canvas');
  if (canvas) {
    chart = new TrafficChart(canvas, main.querySelector('.chart-tip'));
    chart.setData(state.traffic);
  }
  updateDynamicUI();
}

function enterApp() {
  stopLive();
  state.summary = null;
  state.summaryError = null;
  state.nodes = null;
  state.nodesError = null;
  state.nodeAction = null;
  state.modeBusy = null;
  state.modeError = null;
  state.subBusy = false;
  state.subForm = { name: '', url: '' };
  state.subFormError = null;
  state.traffic = { current: { up: 0, down: 0, upTotal: 0, downTotal: 0, ts: null }, history: [], live: false };
  state.streamConnected = false;
  renderShell();
  renderCurrentRoute();
  startLive();
  startPolling();
  refreshSummary({ silent: false });
  ensureRouteData();
}

function stopLive() {
  if (eventSource) eventSource.close();
  eventSource = null;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

function startLive() {
  if (eventSource) eventSource.close();
  eventSource = new EventSource('/api/events');
  eventSource.addEventListener('open', () => {
    state.streamConnected = true;
    updateTrafficUI();
  });
  eventSource.addEventListener('traffic', (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (!payload || typeof payload !== 'object') return;
      state.traffic = payload;
      state.streamConnected = true;
      updateTrafficUI();
      chart?.setData(payload);
    } catch { /* an incomplete upstream frame is simply skipped */ }
  });
  eventSource.addEventListener('error', () => {
    state.streamConnected = false;
    updateTrafficUI();
  });
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (!state.authenticated || document.visibilityState === 'hidden') return;
    refreshSummary({ silent: true });
  }, 10000);
}

// ── Navigation and mutations ────────────────────────────────────────────────

function navigate(path, { focus = true } = {}) {
  const target = normalizeRoute(path);
  if (state.mobileNavOpen) setMobileNav(false);
  if (target !== state.route) {
    window.history.pushState({}, '', target);
    state.route = target;
  }
  if (state.authenticated) {
    renderCurrentRoute();
    ensureRouteData();
    if (focus) {
      const main = root.querySelector('#main');
      main?.focus({ preventScroll: true });
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
}

async function handleSelectNode(name) {
  if (!name || state.nodeAction) return;
  state.nodeAction = name;
  state.nodesError = null;
  if (state.route === '/nodes' || state.route === '/') renderCurrentRoute();
  try {
    await api.selectNode(name);
    await refreshSummary({ silent: true });
    if (state.nodes) {
      const view = await api.nodes().catch(() => null);
      if (view) state.nodes = view;
    } else if (state.route === '/nodes') {
      const view = await api.nodes().catch(() => null);
      if (view) state.nodes = view;
    }
    toast(`当前出口已切换到「${routeLabel(name)}」。`, 'success');
    state.nodeAction = null;
    if (state.route === '/nodes' || state.route === '/') renderCurrentRoute();
  } catch (error) {
    state.nodeAction = null;
    state.nodesError = error.message;
    if (state.route === '/nodes' || state.route === '/') renderCurrentRoute();
    toast(error.message, 'error');
  }
}

async function handleDelayAll() {
  if (state.delayAll || state.nodeAction || !state.nodes?.nodes?.length) return;
  state.delayAll = true;
  state.nodesError = null;
  renderCurrentRoute();
  try {
    const data = await api.testAllDelays();
    const results = data.results || [];
    let responsive = 0;
    for (const result of results) {
      const node = state.nodes?.nodes?.find((item) => item.name === result.name);
      if (node) {
        node.delay = result.delay;
        node.ok = result.ok;
        if (result.ok) { node.alive = true; responsive += 1; }
      }
      if (state.summary?.nodes) {
        const summaryNode = state.summary.nodes.find((item) => item.name === result.name);
        if (summaryNode) { summaryNode.delay = result.delay; if (result.ok) summaryNode.alive = true; }
      }
      if (state.summary?.selected === result.name) state.summary.selectedDelay = result.delay;
    }
    if (responsive > 0) toast(`测速完成：${responsive} 条线路有响应。`, 'success');
    else toast('测速完成，这些线路暂时都没有返回延迟。可能是节点离线，或测速地址不可达。', 'info');
  } catch (error) {
    state.nodesError = error.message;
    toast(error.message, 'error');
  } finally {
    state.delayAll = false;
    if (state.route === '/nodes') renderCurrentRoute();
    updateDynamicUI();
  }
}

async function handleDelayNode(name) {
  if (!name || state.delayingNode.has(name) || state.delayAll) return;
  state.delayingNode.add(name);
  state.nodesError = null;
  renderCurrentRoute();
  try {
    const result = await api.testDelay(name);
    const node = state.nodes?.nodes?.find((item) => item.name === name);
    if (node) {
      node.delay = result.delay;
      node.ok = result.ok;
      if (result.ok) node.alive = true;
    }
    if (state.summary?.nodes) {
      const summaryNode = state.summary.nodes.find((item) => item.name === name);
      if (summaryNode) summaryNode.delay = result.delay;
    }
    if (state.summary?.selected === name) state.summary.selectedDelay = result.delay;
    if (result.ok) toast(`${name} · ${formatDelay(result.delay)}`, 'success');
    else toast(`${name} 暂时没有返回延迟。`, 'info');
  } catch (error) {
    state.nodesError = error.message;
    toast(error.message, 'error');
  } finally {
    state.delayingNode.delete(name);
    if (state.route === '/nodes') renderCurrentRoute();
    updateDynamicUI();
  }
}

async function handleMode(mode) {
  if (!['proxy', 'tun'].includes(mode) || state.modeBusy) return;
  if (state.summary?.mode === mode) return;
  state.modeBusy = mode;
  state.modeError = null;
  renderCurrentRoute();
  try {
    await api.setMode(mode);
    await refreshSummary({ silent: true });
    state.modeBusy = null;
    state.modeError = null;
    toast(mode === 'tun' ? '已启用虚拟网卡 TUN，mihomo 已确认接管。' : '已切回规则代理 Proxy。', 'success');
    renderCurrentRoute();
  } catch (error) {
    state.modeBusy = null;
    state.modeError = error.message;
    await refreshSummary({ silent: true });
    renderCurrentRoute();
    root.querySelector('.action-error')?.focus?.();
  }
}

async function handleAddSubscription() {
  if (state.subBusy) return;
  const form = root.querySelector('#add-sub-form');
  if (!form) return;
  const name = state.subForm.name.trim();
  const url = state.subForm.url.trim();
  const errorBox = form.querySelector('#sub-form-error');
  const fail = (message) => {
    state.subFormError = message;
    showErrorBox(errorBox, message);
    const input = form.querySelector('#sub-url');
    if (!url) input?.focus();
  };
  if (!url) { fail('还差一个订阅地址：把完整的 https:// 链接粘贴进来。'); return; }
  if (!/^https?:\/\//i.test(url)) { fail('订阅地址需要以 http:// 或 https:// 开头。'); return; }
  state.subFormError = null;
  showErrorBox(errorBox, '');
  setAddFormBusy(true);
  try {
    const added = await api.addSubscription({ name, url });
    state.subForm = { name: '', url: '' };
    state.nodes = null;
    await refreshSummary({ silent: true });
    state.subBusy = false;
    toast(`「${added.name}」已接入，${added.nodes} 条线路已加载。`, 'success');
    if (state.route === '/subscriptions') renderCurrentRoute();
  } catch (error) {
    state.subBusy = false;
    setAddFormBusy(false);
    if (error instanceof ApiError && error.status === 401) return;
    state.subFormError = error.message;
    showErrorBox(errorBox, error.message);
  }
}

async function handleRefreshSubscription(id) {
  if (!id || state.refreshingSubs.has(id) || state.deletingSub) return;
  state.refreshingSubs.add(id);
  renderCurrentRoute();
  try {
    const updated = await api.refreshSubscription(id);
    if (state.summary?.subscriptions) {
      state.summary.subscriptions = state.summary.subscriptions.map((sub) => sub.id === updated.id ? updated : sub);
    }
    state.nodes = null;
    toast(`「${updated.name}」已更新，共 ${updated.nodes} 条节点。`, 'success');
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) toast(error.message, 'error');
  } finally {
    state.refreshingSubs.delete(id);
    if (state.authenticated && state.route === '/subscriptions') renderCurrentRoute();
  }
}

async function handleLogout() {
  if (!state.authenticated) return;
  try { await api.logout(); } catch { /* the local session still ends */ }
  state.authenticated = false;
  stopLive();
  destroyChart();
  state.summary = null;
  state.nodes = null;
  state.mustChangePassword = false;
  state.passwordMode = null;
  state.passwordBusy = false;
  state.passwordError = null;
  renderLogin();
}

// ── Event wiring ────────────────────────────────────────────────────────────

root.addEventListener('click', (event) => {
  const routeLink = event.target.closest('a[data-route]');
  if (routeLink && state.authenticated) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    navigate(routeLink.dataset.route);
    return;
  }
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  const action = button.dataset.action;
  if (action === 'toggle-password') {
    const input = root.querySelector(`#${button.dataset.target || 'login-password'}`);
    if (!input) return;
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    button.setAttribute('aria-label', showing ? '显示密码' : '隐藏密码');
    const use = button.querySelector('use');
    if (use) use.setAttribute('href', showing ? '#i-eye' : '#i-eye-off');
    input.focus();
  } else if (action === 'toggle-menu') {
    setMobileNav(!state.mobileNavOpen);
  } else if (action === 'logout') {
    handleLogout();
  } else if (action === 'change-password') {
    if (!state.mustChangePassword) {
      stopLive();
      destroyChart();
      renderPasswordChange({ voluntary: true });
    }
  } else if (action === 'cancel-password-change') {
    if (!state.mustChangePassword) enterApp();
  } else if (action === 'refresh-summary') {
    if (state.summaryInFlight) return;
    state.summarySpin = true;
    state.summaryError = null;
    renderCurrentRoute();
    refreshSummary({ silent: false });
  } else if (action === 'retry-boot') {
    boot();
  } else if (action === 'retry-nodes') {
    state.nodes = null;
    state.nodesError = null;
    renderCurrentRoute();
    fetchNodes();
  } else if (action === 'select-node') {
    handleSelectNode(button.dataset.name);
  } else if (action === 'delay-all') {
    handleDelayAll();
  } else if (action === 'delay-node') {
    handleDelayNode(button.dataset.name);
  } else if (action === 'set-mode') {
    handleMode(button.dataset.mode);
  } else if (action === 'refresh-sub') {
    handleRefreshSubscription(button.dataset.id);
  } else if (action === 'remove-sub') {
    const sub = state.summary?.subscriptions?.find((item) => item.id === button.dataset.id);
    if (sub) openDeleteDialog(sub);
  }
});

root.addEventListener('submit', (event) => {
  if (event.target.id === 'login-form') {
    event.preventDefault();
    handleLogin();
  } else if (event.target.id === 'password-change-form') {
    event.preventDefault();
    handlePasswordChange();
  } else if (event.target.id === 'add-sub-form') {
    event.preventDefault();
    handleAddSubscription();
  }
});

root.addEventListener('input', (event) => {
  const target = event.target;
  if (target.id === 'login-password' && state.loginError) {
    state.loginError = null;
    showErrorBox(root.querySelector('#login-error'), '');
  } else if (['password-current', 'password-new', 'password-confirm'].includes(target.id) && state.passwordError) {
    state.passwordError = null;
    showErrorBox(root.querySelector('#password-form-error'), '');
  } else if (target.id === 'sub-name') {
    state.subForm.name = target.value;
  } else if (target.id === 'sub-url') {
    state.subForm.url = target.value;
  }
});

// Clear the typed password whenever the login form leaves the DOM.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.authenticated) refreshSummary({ silent: true });
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.mobileNavOpen) {
    event.preventDefault();
    setMobileNav(false, { returnFocus: true });
  }
});

window.addEventListener('resize', () => {
  if (window.innerWidth > 920 && state.mobileNavOpen) setMobileNav(false);
});

confirmDialog.addEventListener('close', () => {
  const sub = state.pendingDelete;
  if (confirmDialog.returnValue === 'confirm' && sub) confirmDelete(sub);
  else state.pendingDelete = null;
});

setUnauthorizedHandler(() => {
  if (!state.authenticated) return;
  state.authenticated = false;
  stopLive();
  destroyChart();
  state.summary = null;
  state.nodes = null;
  state.mustChangePassword = false;
  state.passwordMode = null;
  state.passwordBusy = false;
  state.passwordError = null;
  renderLogin('登录状态已失效，请重新输入管理密码。');
});

async function boot() {
  state.booted = false;
  applyTheme();
  try {
    const status = await api.authStatus();
    state.booted = true;
    if (status.authenticated) {
      state.authenticated = true;
      if (status.mustChangePassword) renderPasswordChange();
      else enterApp();
    } else {
      renderLogin();
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      renderLogin();
    } else {
      renderBootError(error.message);
    }
  }
}

boot();
