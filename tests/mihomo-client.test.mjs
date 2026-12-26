import assert from 'node:assert/strict';
import test from 'node:test';
import { CoreError } from '../src/errors.js';
import { MihomoClient } from '../src/mihomo-client.js';

function recordingFetch(result = { delay: 235 }) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  };
}

test('delay probes subscription nodes through their provider and encodes each path segment', async () => {
  const { fetchImpl, calls } = recordingFetch({ delay: 235.4 });
  const client = new MihomoClient({ baseUrl: 'http://127.0.0.1:9097', secret: 'local-test', fetchImpl });
  const node = '🇭🇰 香港/测试 #1';
  const providerId = 'easynet-a05f6d152e1b';
  assert.deepEqual(await client.delay(node, 'https://www.gstatic.com/generate_204', 6000, providerId), { delay: 235, message: undefined });
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, `/providers/proxies/${providerId}/${encodeURIComponent(node)}/healthcheck`);
  assert.equal(url.searchParams.get('url'), 'https://www.gstatic.com/generate_204');
  assert.equal(url.searchParams.get('timeout'), '6000');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer local-test');
  assert.equal(calls[0].options.method, 'GET');
});

test('delay retains plain proxy endpoint for built-ins and reports invalid upstream payloads', async () => {
  const { fetchImpl, calls } = recordingFetch({ message: 'no delay field' });
  const client = new MihomoClient({ baseUrl: 'http://127.0.0.1:9097', fetchImpl });
  await assert.rejects(client.delay('DIRECT', 'https://example.test', 1000), (error) => error instanceof CoreError && error.code === 'CORE_BAD_RESPONSE');
  assert.equal(new URL(calls[0].url).pathname, '/proxies/DIRECT/delay');
  assert.equal(new URL(calls[0].url).searchParams.get('timeout'), '1000');
});
