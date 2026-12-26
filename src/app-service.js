import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError, CoreError } from './errors.js';
import {
  AUTO_GROUP_NAME,
  FALLBACK_GROUP_NAME,
  MANAGED_GROUPS,
  MODES,
  SELECTOR_NAME,
  TEST_URL,
  isValidProviderId,
  newProviderId,
  publicSubscription,
  renderConfig,
  validateSubscriptionName,
  validateSubscriptionUrl,
} from './profile.js';

const SUBSCRIPTION_GROUPS = new Set(['Selector', 'URLTest', 'Fallback']);
const BUILTIN_NODES = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE']);

const round = (value) => Math.max(0, Math.round(Number(value) || 0));

export class AppService {
  constructor({ store, client, configPath, runtimeOptions, logger = console, reconcileMs = 5000 }) {
    this.store = store;
    this.client = client;
    this.configPath = configPath;
    this.runtimeOptions = runtimeOptions;
    this.logger = logger;
    this.reconcileMs = reconcileMs;
    this.ready = false;
    this.pendingReload = true;
    this.timer = null;
    this.#lock = Promise.resolve();
  }

  #lock;

  async initialize() {
    await this.store.load();
    await this.#writeCurrentConfig();
    try {
      await this.client.reload(this.configPath);
      this.ready = true;
      this.pendingReload = false;
    } catch (error) {
      this.ready = false;
      this.pendingReload = true;
      this.logger.warn?.('[easynet] mihomo controller not ready yet; will retry reconciliation.');
    }
    return this.getSummary();
  }

  startMaintenance() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.reconcile().catch(() => {
        this.logger.warn?.('[easynet] runtime reconciliation did not complete; retrying.');
      });
    }, this.reconcileMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async #exclusive(operation) {
    const previous = this.#lock;
    let release;
    this.#lock = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  async reconcile() {
    if (!this.pendingReload && this.ready) return;
    await this.#exclusive(async () => {
      try {
        await this.#writeCurrentConfig();
        await this.client.reload(this.configPath);
        this.ready = true;
        this.pendingReload = false;
      } catch {
        this.ready = false;
        this.pendingReload = true;
      }
    });
  }

  async #writeCurrentConfig(state = this.store.current()) {
    const config = renderConfig(state, this.runtimeOptions);
    await fs.mkdir(path.dirname(this.configPath), { recursive: true, mode: 0o700 });
    const temporary = `${this.configPath}.${process.pid}.tmp`;
    await fs.writeFile(temporary, config, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temporary, this.configPath);
  }

  async #rollbackRuntime(previousState) {
    try {
      await this.#writeCurrentConfig(previousState);
      await this.client.reload(this.configPath);
      this.ready = true;
      this.pendingReload = false;
      return true;
    } catch {
      this.ready = false;
      this.pendingReload = true;
      return false;
    }
  }

  async #providers() {
    const result = await this.client.getProviders();
    return result?.providers && typeof result.providers === 'object' ? result.providers : {};
  }

  async #providerFor(id) {
    const providers = await this.#providers();
    return providers[id] ?? null;
  }

  #providerHealthy(provider) {
    return Boolean(provider && Array.isArray(provider.proxies) && provider.proxies.length > 0);
  }

  async #applyStateChange(candidate, extraAction) {
    const previous = this.store.current();
    await this.#writeCurrentConfig(candidate);
    try {
      await this.client.reload(this.configPath);
    } catch (error) {
      const restored = await this.#rollbackRuntime(previous);
      if (!restored) this.logger.warn?.('[easynet] rollback reload is pending reconciliation.');
      throw new AppError('mihomo 没有接受新的配置，已保留原有设置。', {
        status: 502,
        code: 'RUNTIME_RELOAD_FAILED',
      });
    }
    this.ready = true;
    this.pendingReload = false;
    try {
      if (extraAction) await extraAction();
      await this.store.save(candidate);
    } catch (error) {
      const restored = await this.#rollbackRuntime(previous);
      if (!restored) this.logger.warn?.('[easynet] failed-change rollback is pending reconciliation.');
      throw error;
    }
    return this.store.current();
  }

  #groupInfo(proxies, name) {
    const group = proxies[name];
    if (!group) return null;
    const all = Array.isArray(group.all) ? group.all : Array.isArray(group.proxies) ? group.proxies : [];
    return {
      name,
      type: group.type ?? 'Unknown',
      now: group.now ?? null,
      all,
      memberCount: all.length,
      icon: group.icon ?? null,
    };
  }

  async getSummary() {
    const state = this.store.current();
    let data;
    try {
      const [version, configs, proxyData, providerMap, connectionData] = await Promise.all([
        this.client.getVersion(),
        this.client.getConfigs(),
        this.client.getProxies(),
        this.#providers(),
        this.client.getConnections(),
      ]);
      data = { version, configs, proxies: proxyData?.proxies ?? {}, providers: providerMap, connections: connectionData };
    } catch {
      return {
        core: { online: false, version: null },
        mode: state.mode,
        tunnelReady: false,
        selected: 'DIRECT',
        selectedBy: 'DIRECT',
        activeSubscriptionId: state.activeSubscriptionId ?? null,
        groups: [],
        nodes: [],
        subscriptions: state.subscriptions.map((sub) => publicSubscription(sub, null, { active: sub.id === state.activeSubscriptionId })),
        stats: { up: 0, down: 0, connections: 0 },
      };
    }

    const proxies = data.proxies;
    const subscriptions = state.subscriptions.map((sub) => publicSubscription(sub, data.providers[sub.id] ?? null, { active: sub.id === state.activeSubscriptionId }));
    const nodes = this.#collectNodes(state, data.providers, subscriptions);
    const selector = proxies[SELECTOR_NAME];
    const groups = MANAGED_GROUPS.map((name) => this.#groupInfo(proxies, name)).filter(Boolean);
    const connections = Array.isArray(data.connections?.connections) ? data.connections.connections : [];

    const selected = this.#resolveSelected(proxies, selector?.now ?? 'DIRECT');
    for (const node of nodes) node.selected = node.name === selected;
    const selectedNode = nodes.find((node) => node.selected) ?? null;
    return {
      core: { online: true, version: data.version?.version ?? null },
      mode: state.mode,
      tunnelReady: Boolean(data.configs?.tun?.enable) && this.ready,
      selected,
      selectedBy: selector?.now ?? 'DIRECT',
      selectedDelay: selectedNode?.delay ?? null,
      activeSubscriptionId: state.activeSubscriptionId ?? null,
      groups,
      nodes,
      subscriptions,
      stats: {
        up: round(data.connections?.uploadTotal),
        down: round(data.connections?.downloadTotal),
        connections: connections.length,
      },
    };
  }

  #activeSubscriptions(state) {
    const activeId = typeof state.activeSubscriptionId === 'string' ? state.activeSubscriptionId : null;
    if (!activeId) return [];
    const active = state.subscriptions.find((sub) => sub.id === activeId);
    return active ? [active] : [];
  }

  #collectNodes(state, providers, subscriptions) {
    const activeIds = new Set(this.#activeSubscriptions(state).map((sub) => sub.id));
    const seen = new Set();
    const nodes = [];
    for (const sub of subscriptions) {
      if (!activeIds.has(sub.id) || !sub.ready) continue;
      const provider = providers[sub.id];
      if (!provider || !Array.isArray(provider.proxies)) continue;
      for (const raw of provider.proxies) {
        if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string') continue;
        const name = raw.name;
        if (!name || seen.has(name) || BUILTIN_NODES.has(name)) continue;
        seen.add(name);
        const history = Array.isArray(raw.history) ? raw.history : [];
        const latest = history.length > 0 ? history[history.length - 1] : null;
        nodes.push({
          name,
          type: raw.type ?? 'Unknown',
          providerId: sub.id,
          providerName: sub.name,
          alive: raw.alive !== false,
          delay: latest && Number.isFinite(latest.delay) && latest.delay > 0 ? latest.delay : null,
        });
      }
    }
    return nodes;
  }

  #resolveSelected(proxies, initial) {
    let name = initial;
    const visited = new Set();
    while (!visited.has(name)) {
      visited.add(name);
      const entry = proxies[name];
      if (!entry || !SUBSCRIPTION_GROUPS.has(entry.type)) break;
      if (typeof entry.now !== 'string' || !entry.now || entry.now === name) break;
      name = entry.now;
    }
    return name;
  }

  async getGroups() {
    const [proxyData, version] = await Promise.all([this.client.getProxies(), this.client.getVersion()]);
    const proxies = proxyData?.proxies ?? {};
    const groups = MANAGED_GROUPS.map((name) => this.#groupInfo(proxies, name)).filter(Boolean);
    const selectorNow = proxies[SELECTOR_NAME]?.now ?? 'DIRECT';
    return {
      core: { online: true, version: version?.version ?? null },
      selected: this.#resolveSelected(proxies, selectorNow),
      selectedBy: selectorNow,
      groups,
    };
  }

  async getNodes() {
    const state = this.store.current();
    const [proxyData, providers, version] = await Promise.all([
      this.client.getProxies(),
      this.#providers(),
      this.client.getVersion(),
    ]);
    const proxies = proxyData?.proxies ?? {};
    const groups = MANAGED_GROUPS.map((name) => this.#groupInfo(proxies, name)).filter(Boolean);
    const subscriptions = state.subscriptions.map((sub) => publicSubscription(sub, providers[sub.id] ?? null, { active: sub.id === state.activeSubscriptionId }));
    const nodes = this.#collectNodes(state, providers, subscriptions);
    const selectorNow = proxies[SELECTOR_NAME]?.now ?? 'DIRECT';
    const selected = this.#resolveSelected(proxies, selectorNow);
    for (const node of nodes) node.selected = node.name === selected;
    return {
      core: { online: true, version: version?.version ?? null },
      selected,
      selectedBy: selectorNow,
      activeSubscriptionId: state.activeSubscriptionId ?? null,
      groups,
      nodes,
      subscriptions,
    };
  }

  async #waitForTun(expected, timeoutMs = 2200) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const configs = await this.client.getConfigs();
      if ((configs?.tun?.enable === true) === expected) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new AppError(
      expected
        ? '虚拟网卡没有成功启动：mihomo 缺少 TUN 权限或设备不可用。当前仍保持原模式；Docker 部署需要 NET_ADMIN 和 /dev/net/tun。'
        : 'mihomo 没有确认已关闭虚拟网卡，请稍后重试。',
      { status: 409, code: expected ? 'TUN_UNAVAILABLE' : 'PROXY_MODE_UNCONFIRMED' },
    );
  }

  async setMode(rawMode) {
    if (!MODES.includes(rawMode)) {
      throw new AppError('未知的代理模式。', { status: 400, code: 'INVALID_MODE' });
    }
    return this.#exclusive(async () => {
      const current = this.store.current();
      if (current.mode === rawMode && this.ready && !this.pendingReload) {
        return { mode: rawMode };
      }
      const candidate = { ...current, mode: rawMode };
      try {
        await this.#applyStateChange(candidate, async () => {
          await this.#waitForTun(rawMode === 'tun');
        });
        return { mode: rawMode };
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError('切换模式失败，原有设置已恢复。', { status: 502, code: 'MODE_SWITCH_FAILED' });
      }
    });
  }

  #selectableNames(group, groupName) {
    if (!group) return [];
    const names = Array.isArray(group.all) ? group.all : Array.isArray(group.proxies) ? group.proxies : [];
    // Some cores omit DIRECT from the explicit list; it is always safe as a fallback in selector.
    if (groupName === SELECTOR_NAME && !names.includes('DIRECT')) return [...names, 'DIRECT'];
    return names;
  }

  async selectNode(rawName, rawGroup = SELECTOR_NAME) {
    if (typeof rawName !== 'string' || rawName.length === 0 || rawName.length > 512) {
      throw new AppError('节点名称格式不正确。', { status: 400, code: 'INVALID_NODE' });
    }
    const groupName = typeof rawGroup === 'string' && rawGroup.length > 0 ? rawGroup : SELECTOR_NAME;
    if (!MANAGED_GROUPS.includes(groupName)) {
      throw new AppError('不支持切换这个代理组。', { status: 400, code: 'UNKNOWN_GROUP' });
    }
    const proxyData = await this.client.getProxies();
    const group = proxyData?.proxies?.[groupName];
    if (!group) throw new CoreError('mihomo 尚未提供节点选择组。', { code: 'GROUP_MISSING' });
    const groupType = String(group.type || '').toLowerCase();
    if (groupType !== 'selector' && groupType !== 'select') {
      throw new AppError('这个代理组不支持手动切换。', { status: 400, code: 'GROUP_NOT_SELECTABLE' });
    }
    const selectable = this.#selectableNames(group, groupName);
    if (!selectable.includes(rawName)) {
      throw new AppError('这个节点不在当前可用列表中。', { status: 400, code: 'UNKNOWN_NODE' });
    }
    if (BUILTIN_NODES.has(rawName) && rawName !== 'DIRECT') {
      throw new AppError('这个节点不在当前可用列表中。', { status: 400, code: 'UNKNOWN_NODE' });
    }
    await this.client.selectProxy(groupName, rawName);
    return { group: groupName, selected: rawName };
  }

  #delayErrorMessage(error) {
    if (error instanceof CoreError) {
      // The provider health-check uses 504 on timeout and 503 when no member
      // produced a delay; both mean the probe did not reach the test URL.
      if (error.status === 504 || error.status === 503 || error.status === 408) return '测速超时';
      if (error.status === 404) return '节点不存在或核心未就绪';
      if (error.status === 400) return '测速参数被核心拒绝';
      if (error.status === 401 || error.status === 403) return '核心认证失败';
      if (error.status >= 500) return `核心错误 (${error.status})`;
      if (error.status > 0) return `测速失败 (HTTP ${error.status})`;
      return '核心暂时不可用';
    }
    return '测速失败';
  }

  async testDelay(rawName, { all = false } = {}) {
    if (!all && (typeof rawName !== 'string' || rawName.length === 0 || rawName.length > 512)) {
      throw new AppError('节点名称格式不正确。', { status: 400, code: 'INVALID_NODE' });
    }
    const view = await this.getNodes();
    const candidates = all ? view.nodes : view.nodes.filter((node) => node.name === rawName);
    if (!candidates.length) throw new AppError('这个节点不在当前可用列表中。', { status: 400, code: 'UNKNOWN_NODE' });
    const results = [];
    let cursor = 0;
    const workers = Array.from({ length: Math.min(4, candidates.length) }, async () => {
      while (cursor < candidates.length) {
        const node = candidates[cursor++];
        try {
          const result = await this.client.delay(node.name, TEST_URL, 6000, node.providerId);
          const delay = Number(result?.delay);
          if (Number.isFinite(delay) && delay > 0) {
            results.push({ name: node.name, ok: true, delay: Math.round(delay) });
          } else {
            results.push({ name: node.name, ok: false, delay: null, error: '核心未返回有效延迟' });
          }
        } catch (error) {
          // Single-node failures must not fail the whole batch; auth/core-offline are surfaced by callers.
          if (error instanceof CoreError && (error.status === 401 || error.status === 403)) throw error;
          if (error instanceof CoreError && error.code === 'CORE_UNAVAILABLE') throw error;
          results.push({ name: node.name, ok: false, delay: null, error: this.#delayErrorMessage(error) });
        }
      }
    });
    await Promise.all(workers);
    const order = new Map(candidates.map((node, index) => [node.name, index]));
    results.sort((a, b) => order.get(a.name) - order.get(b.name));
    return all ? { results } : results[0];
  }

  async addSubscription({ url: rawUrl, name: rawName }) {
    const { url, host } = validateSubscriptionUrl(rawUrl);
    const fallback = host;
    const name = validateSubscriptionName(rawName, fallback);
    return this.#exclusive(async () => {
      const current = this.store.current();
      const id = newProviderId();
      const sub = { id, name, url, createdAt: new Date().toISOString() };
      const activeSubscriptionId = current.activeSubscriptionId ?? id;
      const candidate = {
        ...current,
        activeSubscriptionId,
        subscriptions: [...current.subscriptions, sub],
      };
      let provider;
      await this.#applyStateChange(candidate, async () => {
        try {
          await this.client.updateProvider(id);
        } catch (error) {
          if (error instanceof CoreError) {
            throw new AppError('订阅源没有返回可用节点，请检查地址或订阅内容后重试。', {
              status: 400,
              code: 'SUBSCRIPTION_REJECTED',
            });
          }
          throw error;
        }
        provider = await this.#providerFor(id);
        if (!this.#providerHealthy(provider)) {
          throw new AppError('订阅源没有返回可用节点，请检查地址或订阅内容。', {
            status: 400,
            code: 'SUBSCRIPTION_EMPTY',
          });
        }
      });
      provider = provider ?? await this.#providerFor(id).catch(() => null);
      return publicSubscription(sub, provider, { active: this.store.current().activeSubscriptionId === sub.id });
    });
  }

  async deleteSubscription(rawId) {
    const id = String(rawId);
    return this.#exclusive(async () => {
      const current = this.store.current();
      if (!current.subscriptions.some((sub) => sub.id === id)) {
        throw new AppError('这个订阅已经不存在。', { status: 404, code: 'SUBSCRIPTION_NOT_FOUND' });
      }
      const subscriptions = current.subscriptions.filter((sub) => sub.id !== id);
      const activeSubscriptionId = current.activeSubscriptionId === id
        ? (subscriptions[0]?.id ?? null)
        : current.activeSubscriptionId;
      const candidate = { ...current, activeSubscriptionId, subscriptions };
      await this.#applyStateChange(candidate);
      await fs.rm(path.join(path.dirname(this.configPath), 'providers', `${id}.yaml`), { force: true }).catch(() => {});
      return { deleted: id, activeSubscriptionId };
    });
  }

  async activateSubscription(rawId) {
    const id = String(rawId);
    if (!isValidProviderId(id)) {
      throw new AppError('订阅标识格式不正确。', { status: 400, code: 'INVALID_SUBSCRIPTION_ID' });
    }
    return this.#exclusive(async () => {
      const current = this.store.current();
      const sub = current.subscriptions.find((item) => item.id === id);
      if (!sub) {
        throw new AppError('这个订阅已经不存在。', { status: 404, code: 'SUBSCRIPTION_NOT_FOUND' });
      }
      if (current.activeSubscriptionId === id && this.ready && !this.pendingReload) {
        const provider = await this.#providerFor(id).catch(() => null);
        return { activated: id, activeSubscriptionId: id, subscription: publicSubscription(sub, provider, { active: true }) };
      }
      const candidate = { ...current, activeSubscriptionId: id };
      await this.#applyStateChange(candidate);
      const provider = await this.#providerFor(id).catch(() => null);
      return { activated: id, activeSubscriptionId: id, subscription: publicSubscription(sub, provider, { active: true }) };
    });
  }

  async refreshSubscription(rawId) {
    const id = String(rawId);
    const sub = this.store.current().subscriptions.find((item) => item.id === id);
    if (!sub) throw new AppError('这个订阅已经不存在。', { status: 404, code: 'SUBSCRIPTION_NOT_FOUND' });
    return this.#exclusive(async () => {
      try {
        await this.client.updateProvider(id);
      } catch (error) {
        if (error instanceof CoreError) {
          throw new AppError('订阅源更新失败，请检查地址或稍后重试，已保留之前的节点。', {
            status: 400,
            code: 'SUBSCRIPTION_REFRESH_FAILED',
          });
        }
        throw error;
      }
      const provider = await this.#providerFor(id);
      if (!this.#providerHealthy(provider)) {
        throw new AppError('订阅源这次没有返回可用节点，已保留之前的节点。', {
          status: 400,
          code: 'SUBSCRIPTION_EMPTY',
        });
      }
      return publicSubscription(sub, provider, { active: this.store.current().activeSubscriptionId === sub.id });
    });
  }
}
