import fs from 'node:fs/promises';
import path from 'node:path';
import { CoreError } from '../../src/errors.js';

export const SELECTOR = '节点选择';
export const AUTO_GROUP = '自动选择';
export const FALLBACK_GROUP = '故障转移';
export const HKG = 'HKG · Edge 01';
export const NRT = 'NRT · Edge 02';
export const SG = 'SG · Edge 03';
export const INITIAL_SUB_ID = 'easynet-aaaaaaaaaaaa';

export function makeProvider(names = [HKG, NRT, 'DIRECT']) {
  return {
    updatedAt: '2026-12-25T15:00:00.000Z',
    proxies: names.map((name, index) => ({
      name,
      type: index === 1 ? 'Vmess' : 'Shadowsocks',
      alive: index !== 1,
      history: index === 0 ? [{ delay: 52 }, { delay: 48 }] : [],
    })),
  };
}

export class FakeMihomoClient {
  constructor() {
    this.offline = false;
    this.reloadFailuresRemaining = 0;
    this.tunRejected = false;
    this.offlineUpdates = false;
    this.emptyUpdates = false;
    this.reloadCount = 0;
    this.updateCounts = new Map();
    this.delayResults = new Map([[HKG, 54], [NRT, new Error('timeout')]]);
    this.version = { version: 'v-test-1.0' };
    this.configs = { tun: { enable: false } };
    this.providers = {};
    this.onProviderWrite = null;
    this.proxies = {
      [SELECTOR]: { type: 'Selector', now: AUTO_GROUP, all: [AUTO_GROUP, FALLBACK_GROUP, 'DIRECT', HKG, NRT] },
      [AUTO_GROUP]: { type: 'URLTest', now: HKG, all: [HKG, NRT] },
      [FALLBACK_GROUP]: { type: 'Fallback', now: HKG, all: [HKG, NRT] },
    };
    this.connections = {
      uploadTotal: 1234.6,
      downloadTotal: 5000000.2,
      connections: [{ id: 'connection-one' }],
    };
  }

  #online() {
    if (this.offline) throw new CoreError('offline', { code: 'CORE_UNAVAILABLE' });
  }

  async getVersion() {
    this.#online();
    return structuredClone(this.version);
  }

  async getConfigs() {
    this.#online();
    return structuredClone(this.configs);
  }

  async getProxies() {
    this.#online();
    return { proxies: structuredClone(this.proxies) };
  }

  async getProviders() {
    this.#online();
    return { providers: structuredClone(this.providers) };
  }

  async getConnections() {
    this.#online();
    return structuredClone(this.connections);
  }

  async reload(configPath) {
    this.reloadCount += 1;
    if (this.reloadFailuresRemaining > 0) {
      this.reloadFailuresRemaining -= 1;
      throw new CoreError('reload unavailable', { code: 'CORE_UNAVAILABLE' });
    }
    const text = await fs.readFile(configPath, 'utf8');
    const requested = /tun:\n  enable: true\n/.test(text);
    this.configs = { tun: { enable: requested && !this.tunRejected } };
  }

  async updateProvider(id) {
    if (this.offlineUpdates) throw new CoreError('provider rejected', { status: 403, code: 'CORE_HTTP_ERROR' });
    const count = (this.updateCounts.get(id) ?? 0) + 1;
    this.updateCounts.set(id, count);
    if (this.onProviderWrite) await this.onProviderWrite(id);
    if (this.emptyUpdates) {
      this.providers[id] = { updatedAt: '2026-12-25T16:00:00.000Z', proxies: [] };
      return null;
    }
    const names = count === 1 ? [SG, 'JP · Edge 04', 'DIRECT'] : [SG, 'JP · Edge 04', 'US · Edge 05', 'DIRECT'];
    this.providers[id] = {
      updatedAt: `2026-12-25T16:0${count}:00.000Z`,
      proxies: names.map((name) => ({ name, type: 'Trojan', alive: true, history: [{ delay: 91 }] })),
    };
    return null;
  }

  async selectProxy(group, name) {
    this.#online();
    this.proxies[group].now = name;
    return null;
  }

  async delay(name, url, timeoutMs, providerId) {
    this.#online();
    this.lastDelay = { name, url, timeoutMs, providerId };
    const result = this.delayResults.get(name);
    if (result instanceof Error) throw result;
    if (result === undefined) throw new CoreError('proxy missing', { status: 404, code: 'CORE_HTTP_ERROR' });
    return { delay: result };
  }
}

export function initialState(subscriptions = [], { activeSubscriptionId } = {}) {
  const normalized = subscriptions.map((id) => ({
    id,
    name: '本地订阅',
    url: `https://subscriptions.example/${id}?token=not-public`,
    createdAt: '2026-12-25T10:00:00.000Z',
  }));
  return {
    version: 1,
    mode: 'proxy',
    activeSubscriptionId: activeSubscriptionId === undefined ? (normalized[0]?.id ?? null) : activeSubscriptionId,
    subscriptions: normalized,
  };
}

export function defaultRuntimeOptions() {
  return {
    secret: 'unit-test-controller-secret-0123456789',
    mixedPort: 7890,
    controllerPort: 9097,
    dnsPort: 1053,
    allowLan: true,
  };
}

export async function providerFile(dir, id) {
  await fs.mkdir(path.join(dir, 'providers'), { recursive: true });
  await fs.writeFile(path.join(dir, 'providers', `${id}.yaml`), 'proxies: []\n', 'utf8');
}
