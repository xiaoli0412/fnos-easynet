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
        groups: [],
        nodes: [],
        subscriptions: state.subscriptions.map((sub) => publicSubscription(sub, null)),
        stats: { up: 0, down: 0, connections: 0 },
      };
    }

    const proxies = data.proxies;
    const subscriptions = state.subscriptions.map((sub) => publicSubscription(sub, data.providers[sub.id] ?? null));
    const nodes = this.#collectNodes(state, data.providers, subscriptions);
    const selector = proxies[SELECTOR_NAME];
    const groups = MANAGED_GROUPS.map((name) => {
      const group = proxies[name];
      if (!group) return null;
      return {
        name,
        type: group.type,
        now: group.now ?? null,
        all: Array.isArray(group.all) ? group.all : Array.isArray(group.proxies) ? group.proxies : [],
        icon: group.icon ?? null,
      };
    }).filter(Boolean);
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

  #collectNodes(state, providers, subscriptions) {
    const seen = new Set();
    const nodes = [];
    for (const sub of subscriptions) {
      if (!sub.ready) continue;
      const provider = providers[sub.id];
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

  async getNodes() {
    const state = this.store.current();
    const [proxyData, providers, version] = await Promise.all([
      this.client.getProxies(),
      this.#providers(),
      this.client.getVersion(),
    ]);
    const proxies = proxyData?.proxies ?? {};
    const groups = MANAGED_GROUPS.map((name) => {
      const group = proxies[name];
      if (!group) return null;
      return {
        name,
        type: group.type,
        now: group.now ?? null,
        all: Array.isArray(group.all) ? group.all : Array.isArray(group.proxies) ? group.proxies : [],
      };
    }).filter(Boolean);
    const subscriptions = [];
    for (const sub of state.subscriptions) {
      const provider = providers[sub.id] ?? null;
      subscriptions.push(publicSubscription(sub, provider));
    }
    const nodes = this.#collectNodes(state, providers, subscriptions);
    const selectorNow = proxies[SELECTOR_NAME]?.now ?? 'DIRECT';
    const selected = this.#resolveSelected(proxies, selectorNow);
    for (const node of nodes) node.selected = node.name === selected;
    return {
      core: { online: true, version: version?.version ?? null },
      selected,
      selectedBy: selectorNow,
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

  async selectNode(rawName) {
    if (typeof rawName !== 'string' || rawName.length === 0 || rawName.length > 512) {
      throw new AppError('节点名称格式不正确。', { status: 400, code: 'INVALID_NODE' });
    }
    const proxyData = await this.client.getProxies();
    const group = proxyData?.proxies?.[SELECTOR_NAME];
    if (!group || !Array.isArray(group.all)) throw new CoreError('mihomo 尚未提供节点选择组。', { code: 'GROUP_MISSING' });
    if (!group.all.includes(rawName) || BUILTIN_NODES.has(rawName) && rawName !== 'DIRECT') {
      throw new AppError('这个节点不在当前可用列表中。', { status: 400, code: 'UNKNOWN_NODE' });
    }
    if (group.all.includes(AUTO_GROUP_NAME) && (rawName === AUTO_GROUP_NAME || rawName === FALLBACK_GROUP_NAME)) {
      // Auto groups are valid selectable entries. They are intentionally allowed.
    }
    await this.client.selectProxy(SELECTOR_NAME, rawName);
    return { group: SELECTOR_NAME, selected: rawName };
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
          const result = await this.client.delay(node.name, TEST_URL, 6000);
          const delay = Number(result?.delay);
          results.push({ name: node.name, ok: Number.isFinite(delay) && delay > 0, delay: Number.isFinite(delay) && delay > 0 ? delay : null });
        } catch {
          results.push({ name: node.name, ok: false, delay: null });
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
      const candidate = { ...current, subscriptions: [...current.subscriptions, sub] };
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
      return publicSubscription(sub, provider);
    });
  }

  async deleteSubscription(rawId) {
    const id = String(rawId);
    return this.#exclusive(async () => {
      const current = this.store.current();
      if (!current.subscriptions.some((sub) => sub.id === id)) {
        throw new AppError('这个订阅已经不存在。', { status: 404, code: 'SUBSCRIPTION_NOT_FOUND' });
      }
      const candidate = { ...current, subscriptions: current.subscriptions.filter((sub) => sub.id !== id) };
      await this.#applyStateChange(candidate);
      await fs.rm(path.join(path.dirname(this.configPath), 'providers', `${id}.yaml`), { force: true }).catch(() => {});
      return { deleted: id };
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
      return publicSubscription(sub, provider);
    });
  }
}
