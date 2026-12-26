import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { TrafficHub } from '../src/traffic-hub.js';

async function waitFor(predicate, { timeoutMs = 3000, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function upstream(t, handler) {
  const instance = http.createServer(handler);
  await new Promise((resolve, reject) => {
    instance.once('error', reject);
    instance.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    instance.closeAllConnections?.();
    await new Promise((resolve) => instance.close(resolve));
  });
  return `http://127.0.0.1:${instance.address().port}`;
}

class CaptureResponse {
  constructor() {
    this.status = null;
    this.headers = null;
    this.writes = [];
    this.ended = false;
  }

  writeHead(status, headers) {
    this.status = status;
    this.headers = headers;
  }

  write(chunk) {
    if (this.ended) throw new Error('write after end');
    this.writes.push(String(chunk));
    return true;
  }

  end(chunk = '') {
    if (chunk) this.writes.push(String(chunk));
    this.ended = true;
  }
}

test('TrafficHub authenticates upstream SSE, buffers split lines, filters malformed samples, caps history, and detaches clients', async (t) => {
  const requests = [];
  let hold;
  let finishFirst;
  const baseUrl = await upstream(t, (req, res) => {
    requests.push({ url: req.url, authorization: req.headers.authorization });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.flushHeaders();
    const first = `${JSON.stringify({ up: 10, down: 20, upTotal: 100, downTotal: 200 })}\n`;
    res.write(first.slice(0, 9));
    finishFirst = () => {
      res.write(first.slice(9));
      res.write('{not-json}\n');
      res.write('{"up":9}\n');
      res.write(`${JSON.stringify({ up: -3, down: 30.8, upTotal: 90, downTotal: 300 })}\n`);
    };
    hold = res;
  });
  const warnings = [];
  const hub = new TrafficHub({
    client: { baseUrl, secret: 'unit-fanout-secret' },
    historySize: 1,
    logger: { warn: (line) => warnings.push(line) },
  });
  t.after(() => {
    hub.stop();
    hold?.end();
  });
  hub.start();
  const runtime = hub.runtime;
  assert.ok(hub.controller instanceof AbortController);
  assert.ok(hub.keepAlive);
  assert.ok(hub.keepAlive.hasRef() === false);
  assert.equal(hub.start(), undefined);
  assert.equal(hub.runtime, runtime);

  await waitFor(() => hub.live, { label: 'live upstream stream' });
  const request = new EventEmitter();
  const response = new CaptureResponse();
  request.on = EventEmitter.prototype.on.bind(request);
  hub.attach(request, response);
  assert.equal(hub.clients.size, 1);
  assert.equal(response.status, 200);
  assert.equal(response.headers['Content-Type'], 'text/event-stream; charset=utf-8');
  assert.equal(response.headers['Cache-Control'], 'no-cache, no-transform');
  assert.equal(response.headers['X-Accel-Buffering'], 'no');
  assert.equal(response.writes[0], 'retry: 3000\n\n');
  assert.match(response.writes[1], /^event: traffic\ndata: /);

  // Release the remaining samples only after the client attaches, so both
  // broadcasts are observed even on a slow or loaded test runner.
  finishFirst();
  await waitFor(() => hub.current.upTotal === 90, { label: 'second valid traffic sample' });
  assert.deepEqual(requests, [{ url: '/traffic', authorization: 'Bearer unit-fanout-secret' }]);
  assert.equal(hub.live, true);
  assert.equal(hub.current.up, 0);
  assert.equal(hub.current.down, 30.8);
  assert.equal(hub.current.downTotal, 300);
  assert.ok(Number.isFinite(hub.current.ts));
  assert.deepEqual(hub.history, [{ ts: hub.current.ts, up: 0, down: 30.8 }]);
  assert.equal(warnings.length, 0);
  const snapshots = response.writes.filter((chunk) => chunk.startsWith('event: traffic\ndata: '));
  assert.ok(snapshots.length >= 3);
  const last = JSON.parse(snapshots.at(-1).split('\ndata: ')[1].trim());
  assert.deepEqual(last.current, hub.current);
  assert.equal(last.live, true);
  const copy = hub.snapshot();
  copy.history.pop();
  copy.current.up = 999;
  assert.equal(hub.history.length, 1);
  assert.equal(hub.current.up, 0);

  request.emit('close');
  assert.equal(hub.clients.size, 0);
  const secondRequest = new EventEmitter();
  const secondResponse = new CaptureResponse();
  hub.attach(secondRequest, secondResponse);
  assert.equal(hub.clients.size, 1);
  hub.stop();
  await runtime;
  assert.equal(hub.clients.size, 0);
  assert.equal(hub.stopped, true);
  assert.equal(hub.live, false);
  assert.equal(hub.keepAlive, null);
  assert.equal(hub.controller.signal.aborted, true);
  assert.equal(secondResponse.ended, true);
  hold.end();
});

test('TrafficHub retries unavailable upstream, keeps serving raw upstream auth only when configured, and stops cleanly', async (t) => {
  let attempts = 0;
  let seenAuthorization = 'unset';
  const baseUrl = await upstream(t, (req, res) => {
    attempts += 1;
    seenAuthorization = req.headers.authorization;
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end('{"message":"warming up"}');
  });
  const warnings = [];
  const hub = new TrafficHub({
    client: { baseUrl, secret: '' },
    logger: { warn: (line) => warnings.push(line) },
  });
  t.after(() => hub.stop());
  hub.start();
  const runtime = hub.runtime;
  await waitFor(() => attempts >= 1 && warnings.length >= 1, { label: 'first retryable upstream failure' });
  assert.equal(attempts, 1);
  assert.equal(seenAuthorization, undefined);
  assert.equal(hub.live, false);
  assert.match(warnings[0], /upstream stream unavailable; retrying \(Error\)\./);
  assert.deepEqual(hub.current, { up: 0, down: 0, upTotal: 0, downTotal: 0, ts: null });
  assert.deepEqual(hub.history, []);
  hub.stop();
  await runtime;
  assert.equal(hub.stopped, true);
  assert.ok(attempts >= 1 && attempts <= 2);
  assert.equal(hub.runtime, null);
});

test('TrafficHub stop aborts a pending reconnect without emitting a late warning', async () => {
  let fetches = 0;
  const warnings = [];
  const hub = new TrafficHub({
    client: { baseUrl: 'http://controller.invalid', secret: 'never-serialized' },
    logger: { warn: (line) => warnings.push(line) },
  });
  hub.fetchImpl = async (url, options) => {
    fetches += 1;
    assert.equal(url, 'http://controller.invalid/traffic');
    assert.equal(options.headers.Authorization, 'Bearer never-serialized');
    assert.ok(options.signal instanceof AbortSignal);
    throw new TypeError('fetch failed');
  };
  hub.start();
  const runtime = hub.runtime;
  await waitFor(() => warnings.length === 1 && fetches === 1, { label: 'offline retry sleep' });
  const startedStopping = Date.now();
  hub.stop();
  await runtime;
  assert.equal(Date.now() - startedStopping < 400, true, 'abort should interrupt the backoff sleep');
  assert.equal(fetches, 1);
  assert.equal(warnings.length, 1);
  assert.equal(hub.stop(), undefined);
});
