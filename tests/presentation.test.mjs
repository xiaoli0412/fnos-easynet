import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatDelay, delayClass, formatDuration, formatBytes, normalizeTraffic } from '../web/assets/format.js';
import { COUNTRIES, inferNodeGeo } from '../src/node-geo.js';
import { flagMarkup, renderMap } from '../web/assets/geo.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('latency labels stay in milliseconds above one second', () => {
  for (const [raw, expected] of [[0.4, '1 ms'], [42, '42 ms'], [999, '999 ms'], [1000, '1000 ms'], [2380, '2380 ms'], ['1560.4', '1560 ms']]) {
    assert.equal(formatDelay(raw), expected);
  }
  assert.equal(formatDelay(null), null);
  assert.equal(formatDelay(0), null);
  assert.equal(formatDelay(Number.NaN), null);
  assert.equal(delayClass(159), 'is-fast');
  assert.equal(delayClass(160), 'is-medium');
  assert.equal(delayClass(320), 'is-slow');
});

test('byte rates and durations format with stable units', () => {
  assert.equal(formatBytes(1536), '1.50 KB');
  assert.equal(formatBytes(1024 ** 3), '1.00 GB');
  assert.equal(formatDuration(90061), '1 天 1 小时');
  assert.equal(formatDuration(3660), '1 小时 1 分');
  assert.equal(formatDuration(61), '1 分 1 秒');
});

test('subscription traffic normalizes ISO, epoch-second and epoch-millisecond expiry metadata', () => {
  const iso = normalizeTraffic({ upload: 10, download: 20, total: 100, expireAt: '2027-01-05T07:05:36Z' });
  const seconds = normalizeTraffic({ Upload: 10, Download: 20, Total: 100, Expire: 1799132736 });
  const millis = normalizeTraffic({ up: 10, down: 20, total: 100, expire: 1799132736000 });
  assert.equal(iso.used, 30);
  assert.equal(iso.expireAt.toISOString(), '2027-01-05T07:05:36.000Z');
  assert.equal(seconds.expireAt.toISOString(), iso.expireAt.toISOString());
  assert.equal(millis.expireAt.toISOString(), iso.expireAt.toISOString());
  assert.equal(normalizeTraffic({ total: 100, expireAt: null }).expireAt, null);
  assert.equal(normalizeTraffic({ expireAt: 'not-a-date' }), null);
  assert.equal(normalizeTraffic(null), null);
});

test('node geography recognizes regions and Chinese places without guessing IPLC', () => {
  assert.equal(inferNodeGeo('🇭🇰 香港 01').code, 'HK');
  assert.equal(inferNodeGeo('Tokyo Edge 02').code, 'JP');
  assert.equal(inferNodeGeo('Singapore SG').code, 'SG');
  assert.equal(inferNodeGeo('US Los Angeles').code, 'US');
  assert.equal(inferNodeGeo('江苏 南京 01').code, 'CN');
  assert.equal(inferNodeGeo('🇬🇧 London').code, 'GB');
  assert.equal(inferNodeGeo('IPLC 专线 01'), null);
  for (const code of Object.keys(COUNTRIES)) assert.ok(fs.existsSync(path.join(ROOT, 'web', 'assets', 'flags', `${code.toLowerCase()}.svg`)), code);
});

test('flag markup uses bundled SVGs, escapes labels, and has an unknown-region fallback', () => {
  const hk = flagMarkup('HK', { label: '香港<出口>' });
  assert.match(hk, /src="\/assets\/flags\/hk\.svg"/);
  assert.match(hk, /aria-label="香港&lt;出口&gt;"/);
  const unknown = flagMarkup(null, { label: '专线' });
  assert.match(unknown, /flag-unknown/);
  assert.match(unknown, /aria-label="专线"/);
});

test('offline maps render regional marks and escape untrusted labels', () => {
  const nodes = [{ name: '🇹🇼 台湾 01' }, { name: '🇯🇵 东京 01' }, { name: 'IPLC 专线' }];
  const world = renderMap({ mode: 'world', nodes, selectedName: nodes[0].name, label: '全球<出口>' });
  assert.match(world, /data-map-mode="world"/);
  assert.match(world, /data-map-key="JP"/);
  assert.match(world, /class="geo-target"/);
  assert.match(world, /全球&lt;出口&gt;/);
  assert.equal((world.match(/class="geo-point"/g) || []).length, 1);
  const china = renderMap({ mode: 'china', nodes: [{ name: '江苏 南京 01' }, { name: '🇭🇰 香港 01' }], selectedName: '江苏 南京 01' });
  assert.match(china, /data-map-mode="china"/);
  assert.match(china, /data-map-key="cn-nanjing"/);
});
