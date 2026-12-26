import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AppService } from '../src/app-service.js';
import { CoreError } from '../src/errors.js';
import {
  AUTO_GROUP,
  FALLBACK_GROUP,
  FakeMihomoClient,
  HKG,
  INITIAL_SUB_ID,
  NRT,
  SELECTOR,
  SG,
  defaultRuntimeOptions,
  initialState,
  makeProvider,
  providerFile,
} from './helpers/fakes.mjs';

const quiet = { info() {}, warn() {}, error() {} };

async function fixture(t, { state, configure } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'easynet-service-'));
  const configPath = path.join(dir, 'config.yaml');
  const statePath = path.join(dir, 'state.json');
  if (state) await fs.writeFile(statePath, `${JSON.stringify(state)}\n`, 'utf8');
  const fake = new FakeMihomoClient();
  configure?.(fake);
  const store = new (await import('../src/state-store.js')).StateStore(statePath);
  const service = new AppService({
    store,
    client: fake,
    configPath,
    runtimeOptions: defaultRuntimeOptions(),
    logger: quiet,
  });
  t.after(async () => {
    service.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { dir, configPath, statePath, fake, store, service };
}

test('initialize writes the profile even while mihomo is offline and reconciliation heals it', async (t) => {
  const { service, fake, configPath } = await fixture(t, {
    configure: (client) => {
      client.offline = true;
      client.reloadFailuresRemaining = 1;
    },
  });
  const offline = await service.initialize();
  assert.equal(fake.reloadCount, 1);
  assert.equal(service.ready, false);
  assert.equal(service.pendingReload, true);
  assert.deepEqual(offline.core, { online: false, version: null });
  assert.equal(offline.selected, 'DIRECT');
  const written = await fs.readFile(configPath, 'utf8');
  assert.match(written, /external-controller: 127\.0\.0\.1:9097/);
  assert.ok(written.includes(JSON.stringify(defaultRuntimeOptions().secret)));

  fake.offline = false;
  await service.reconcile();
  assert.equal(fake.reloadCount, 2);
  assert.equal(service.ready, true);
  assert.equal(service.pendingReload, false);
  const online = await service.getSummary();
  assert.deepEqual(online.core, { online: true, version: 'v-test-1.0' });
  assert.equal(online.selectedBy, AUTO_GROUP);
});

test('summary follows nested auto groups and returns only public subscription fields', async (t) => {
  const { service, fake } = await fixture(t, { state: initialState([INITIAL_SUB_ID]) });
  fake.providers[INITIAL_SUB_ID] = makeProvider();
  await service.initialize();
  const summary = await service.getSummary();
  assert.equal(summary.core.online, true);
  assert.equal(summary.selectedBy, AUTO_GROUP);
  assert.equal(summary.selected, HKG);
  assert.equal(summary.selectedDelay, 48);
  assert.equal(summary.tunnelReady, false);
  assert.deepEqual(summary.groups.map((group) => group.name), [SELECTOR, AUTO_GROUP, '故障转移']);
  assert.deepEqual(summary.nodes.map((node) => [node.name, node.alive, node.delay, node.selected]), [
    [HKG, true, 48, true],
    [NRT, false, null, false],
  ]);
  assert.deepEqual(summary.stats, { up: 1235, down: 5000000, connections: 1 });
  assert.equal(summary.subscriptions[0].host, 'subscriptions.example');
  assert.equal(summary.subscriptions[0].ready, true);
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes('not-public'), false);
  assert.equal(serialized.includes(defaultRuntimeOptions().secret), false);

  fake.configs.tun.enable = true;
  assert.equal((await service.getSummary()).tunnelReady, true);
  fake.offline = true;
  const degraded = await service.getSummary();
  assert.deepEqual(degraded.core, { online: false, version: null });
  assert.equal(degraded.tunnelReady, false);
  assert.equal(degraded.selected, 'DIRECT');
  assert.equal(degraded.subscriptions[0].ready, false);
  assert.deepEqual(degraded.nodes, []);
});

test('subscription lifecycle validates, reloads, refreshes, and removes its provider artifact', async (t) => {
  const { service, fake, configPath, store } = await fixture(t);
  await service.initialize();
  const added = await service.addSubscription({ url: 'https://subs.example/feed?token=keep-private', name: '   ' });
  assert.match(added.id, /^easynet-[a-f0-9]{12}$/);
  assert.equal(added.name, 'subs.example');
  assert.equal(added.ready, true);
  assert.equal(added.nodes, 3);
  assert.equal(JSON.stringify(added).includes('keep-private'), false);
  assert.equal(store.current().subscriptions.length, 1);
  assert.equal(fake.reloadCount, 2);
  let config = await fs.readFile(configPath, 'utf8');
  assert.ok(config.includes(JSON.stringify('https://subs.example/feed?token=keep-private')));
  assert.match(config, new RegExp(`easynet-[a-f0-9]{12}:`));

  const refreshed = await service.refreshSubscription(added.id);
  assert.equal(refreshed.nodes, 4);
  assert.equal(fake.updateCounts.get(added.id), 2);
  await providerFile(path.dirname(configPath), added.id);
  assert.deepEqual(await service.deleteSubscription(added.id), { deleted: added.id });
  assert.deepEqual(store.current().subscriptions, []);
  config = await fs.readFile(configPath, 'utf8');
  assert.doesNotMatch(config, /proxy-providers:/);
  await assert.rejects(fs.access(path.join(path.dirname(configPath), 'providers', `${added.id}.yaml`)));
  await assert.rejects(service.deleteSubscription(added.id), (error) => error.code === 'SUBSCRIPTION_NOT_FOUND' && error.status === 404);
});

test('failed subscription updates restore the previous profile and never persist the candidate', async (t) => {
  const { service, fake, configPath, store } = await fixture(t);
  await service.initialize();
  fake.emptyUpdates = true;
  await assert.rejects(service.addSubscription({ url: 'https://empty.example/sub', name: '空订阅' }), (error) => {
    assert.equal(error.code, 'SUBSCRIPTION_EMPTY');
    assert.equal(error.status, 400);
    return true;
  });
  assert.deepEqual(store.current().subscriptions, []);
  assert.doesNotMatch(await fs.readFile(configPath, 'utf8'), /proxy-providers:/);

  fake.emptyUpdates = false;
  fake.offlineUpdates = true;
  await assert.rejects(service.addSubscription({ url: 'https://offline.example/sub', name: '离线订阅' }), (error) => {
    assert.equal(error.code, 'SUBSCRIPTION_REJECTED');
    assert.equal(error.status, 400);
    return true;
  });
  assert.deepEqual(store.current().subscriptions, []);
  assert.doesNotMatch(await fs.readFile(configPath, 'utf8'), /proxy-providers:/);
});

test('refresh keeps persisted state on upstream errors and reports canonical error codes', async (t) => {
  const { service, fake, store } = await fixture(t, { state: initialState([INITIAL_SUB_ID]), configure: (client) => { client.emptyUpdates = true; } });
  await service.initialize();
  await assert.rejects(service.refreshSubscription(INITIAL_SUB_ID), (error) => error.code === 'SUBSCRIPTION_EMPTY' && error.status === 400);
  assert.equal(store.current().subscriptions[0].id, INITIAL_SUB_ID);
  fake.emptyUpdates = false;
  fake.offlineUpdates = true;
  await assert.rejects(service.refreshSubscription(INITIAL_SUB_ID), (error) => error.code === 'SUBSCRIPTION_REFRESH_FAILED' && error.status === 400);
  assert.equal(store.current().subscriptions.length, 1);
  await assert.rejects(service.refreshSubscription('easynet-000000000000'), (error) => error.code === 'SUBSCRIPTION_NOT_FOUND' && error.status === 404);
});

test('node selection validates group membership and delay tests preserve UI order', async (t) => {
  const { service, fake } = await fixture(t, { state: initialState([INITIAL_SUB_ID]) });
  fake.providers[INITIAL_SUB_ID] = makeProvider();
  await service.initialize();
  assert.deepEqual(await service.selectNode(NRT), { group: SELECTOR, selected: NRT });
  assert.equal(fake.proxies[SELECTOR].now, NRT);
  assert.equal((await service.getSummary()).selected, NRT);
  assert.deepEqual(await service.selectNode(AUTO_GROUP), { group: SELECTOR, selected: AUTO_GROUP });
  assert.equal((await service.getSummary()).selected, HKG);
  await assert.rejects(service.selectNode('REJECT'), (error) => error.code === 'UNKNOWN_NODE' && error.status === 400);
  await assert.rejects(service.selectNode(''), (error) => error.code === 'INVALID_NODE' && error.status === 400);

  assert.deepEqual(await service.testDelay(HKG), { name: HKG, ok: true, delay: 54 });
  assert.deepEqual(await service.testDelay(NRT), { name: NRT, ok: false, delay: null });
  assert.deepEqual(await service.testDelay(null, { all: true }), {
    results: [
      { name: HKG, ok: true, delay: 54 },
      { name: NRT, ok: false, delay: null },
    ],
  });
  await assert.rejects(service.testDelay(SG), (error) => error.code === 'UNKNOWN_NODE');
  delete fake.proxies[SELECTOR];
  await assert.rejects(service.selectNode(HKG), (error) => error instanceof CoreError && error.code === 'GROUP_MISSING');
});

test('mode switching waits for mihomo confirmation and persists the accepted mode', async (t) => {
  const { service, fake, store, configPath } = await fixture(t);
  await service.initialize();
  assert.deepEqual(await service.setMode('proxy'), { mode: 'proxy' });
  assert.equal(fake.reloadCount, 1);
  assert.deepEqual(await service.setMode('tun'), { mode: 'tun' });
  assert.equal(fake.reloadCount, 2);
  assert.equal(fake.configs.tun.enable, true);
  assert.equal(store.current().mode, 'tun');
  assert.match(await fs.readFile(configPath, 'utf8'), /tun:\n  enable: true\n/);
  assert.deepEqual(await service.setMode('proxy'), { mode: 'proxy' });
  assert.equal(fake.configs.tun.enable, false);
  assert.equal(store.current().mode, 'proxy');
  await assert.rejects(service.setMode('global'), (error) => error.code === 'INVALID_MODE' && error.status === 400);
});

test('rejected TUN capability rolls back both runtime and persisted mode', async (t) => {
  const { service, fake, store, configPath } = await fixture(t, { configure: (client) => { client.tunRejected = true; } });
  await service.initialize();
  await assert.rejects(service.setMode('tun'), (error) => error.code === 'TUN_UNAVAILABLE' && error.status === 409);
  assert.equal(store.current().mode, 'proxy');
  assert.equal(fake.configs.tun.enable, false);
  assert.equal(service.ready, true);
  assert.equal(service.pendingReload, false);
  assert.match(await fs.readFile(configPath, 'utf8'), /tun:\n  enable: false\n/);
});

test('reload failure triggers rollback and pending reconciliation when rollback itself fails first', async (t) => {
  const { service, fake, store, configPath } = await fixture(t);
  await service.initialize();
  fake.reloadFailuresRemaining = 2;
  await assert.rejects(service.setMode('tun'), (error) => error.code === 'RUNTIME_RELOAD_FAILED' && error.status === 502);
  assert.equal(store.current().mode, 'proxy');
  assert.equal(service.ready, false);
  assert.equal(service.pendingReload, true);
  assert.match(await fs.readFile(configPath, 'utf8'), /tun:\n  enable: false\n/);
  await service.reconcile();
  assert.equal(service.ready, true);
  assert.equal(service.pendingReload, false);
  assert.equal(fake.reloadCount, 4);
  assert.equal(fake.configs.tun.enable, false);
});
