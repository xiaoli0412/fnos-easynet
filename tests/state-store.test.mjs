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
  assert.deepEqual(await store.load(), { version: 1, mode: 'proxy', subscriptions: [] });
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { version: 1, mode: 'proxy', subscriptions: [] });
  const reloaded = new StateStore(file);
  assert.deepEqual(await reloaded.load(), { version: 1, mode: 'proxy', subscriptions: [] });
});

test('StateStore saves normalized state and isolates callers from mutation', async (t) => {
  const { file } = await tempFile(t);
  const store = new StateStore(file);
  await store.load();
  const next = {
    version: 1,
    mode: 'tun',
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
  assert.deepEqual(Object.keys(saved).sort(), ['mode', 'subscriptions', 'version']);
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
  ];
  for (const value of invalid) {
    await fs.writeFile(file, JSON.stringify(value), 'utf8');
    await assert.rejects(() => new StateStore(file).load(), (error) => error.code === 'STATE_CORRUPT');
  }
});
