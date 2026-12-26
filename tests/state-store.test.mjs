import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { StateStore } from '../src/state-store.js';

async function tempFile(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'easynet-state-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'nested', 'state.json') };
}

test('StateStore creates a valid default state on first load', async (t) => {
  const { file } = await tempFile(t);
  const store = new StateStore(file);
  assert.deepEqual(await store.load(), { version: 1, mode: 'proxy', activeSubscriptionId: null, subscriptions: [] });
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { version: 1, mode: 'proxy', activeSubscriptionId: null, subscriptions: [] });
  const reloaded = new StateStore(file);
  assert.deepEqual(await reloaded.load(), { version: 1, mode: 'proxy', activeSubscriptionId: null, subscriptions: [] });
});

test('StateStore saves normalized state and isolates callers from mutation', async (t) => {
  const { file } = await tempFile(t);
  const store = new StateStore(file);
  await store.load();
  const next = {
    version: 1,
    mode: 'tun',
    activeSubscriptionId: 'easynet-0123456789ab',
    subscriptions: [{
      id: 'easynet-0123456789ab',
      name: '家里',
      url: 'https://example.test/sub?token=private',
      createdAt: '2026-12-25T10:00:00.000Z',
      ignored: 'not persisted',
    }],
    extra: true,
  };
  const saved = await store.save(next);
  assert.deepEqual(Object.keys(saved).sort(), ['activeSubscriptionId', 'mode', 'subscriptions', 'version']);
  assert.deepEqual(Object.keys(saved.subscriptions[0]).sort(), ['createdAt', 'id', 'name', 'url']);
  saved.subscriptions[0].name = 'mutated clone';
  next.subscriptions.length = 0;
  assert.equal(store.current().subscriptions[0].name, '家里');
  const disk = new StateStore(file);
  assert.deepEqual(await disk.load(), store.current());
});

test('StateStore reports malformed or structurally corrupt state without overwriting it', async (t) => {
  const { file } = await tempFile(t);
  await fs.mkdir(path.dirname(file), { recursive: true });
  assert.equal(new StateStore(file).state, null);
  assert.throws(() => new StateStore(file).current(), /load\(\).*before/);

  await fs.writeFile(file, '{broken', 'utf8');
  await assert.rejects(() => new StateStore(file).load(), (error) => error.code === 'STATE_CORRUPT');
  assert.equal(await fs.readFile(file, 'utf8'), '{broken');
});

test('StateStore rejects unknown versions, modes, duplicate ids, and incomplete records', async (t) => {
  const { file } = await tempFile(t);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const goodSub = {
    id: 'easynet-0123456789ab',
    name: '线路',
    url: 'https://example.test/sub',
    createdAt: '2026-12-25T10:00:00.000Z',
  };
  const invalid = [
    { version: 2, mode: 'proxy', subscriptions: [] },
    { version: 1, mode: 'global', subscriptions: [] },
    { version: 1, mode: 'proxy' },
    { version: 1, mode: 'proxy', subscriptions: [{ ...goodSub, id: '../../bad' }] },
    { version: 1, mode: 'proxy', subscriptions: [goodSub, { ...goodSub }] },
    { version: 1, mode: 'proxy', subscriptions: [{ ...goodSub, url: 2 }] },
    { version: 1, mode: 'proxy', activeSubscriptionId: 'nope', subscriptions: [] },
    { version: 1, mode: 'proxy', activeSubscriptionId: 'easynet-ffffffffffff', subscriptions: [goodSub] },
  ];
  for (const value of invalid) {
    await fs.writeFile(file, JSON.stringify(value), 'utf8');
    await assert.rejects(() => new StateStore(file).load(), (error) => error.code === 'STATE_CORRUPT');
  }
});

test('StateStore migrates legacy state without activeSubscriptionId losslessly', async (t) => {
  const { file } = await tempFile(t);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const legacy = {
    version: 1,
    mode: 'proxy',
    subscriptions: [
      { id: 'easynet-111111111111', name: '一', url: 'https://a.example/sub', createdAt: '2026-12-25T10:00:00.000Z' },
      { id: 'easynet-222222222222', name: '二', url: 'https://b.example/sub', createdAt: '2026-12-25T10:00:01.000Z' },
    ],
  };
  await fs.writeFile(file, JSON.stringify(legacy), 'utf8');
  const store = new StateStore(file);
  const loaded = await store.load();
  assert.equal(loaded.activeSubscriptionId, 'easynet-111111111111');
  assert.equal(loaded.subscriptions.length, 2);

  const emptyLegacy = { version: 1, mode: 'tun', subscriptions: [] };
  const { file: file2 } = await tempFile(t);
  await fs.mkdir(path.dirname(file2), { recursive: true });
  await fs.writeFile(file2, JSON.stringify(emptyLegacy), 'utf8');
  const loaded2 = await new StateStore(file2).load();
  assert.equal(loaded2.activeSubscriptionId, null);
  assert.equal(loaded2.mode, 'tun');
});
