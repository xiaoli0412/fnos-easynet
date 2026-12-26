import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);

test('shell entrypoints are LF-only and Dockerfile selects the compatible core', async () => {
  const entrypoint = await readFile(new URL('scripts/docker-entrypoint.sh', root), 'utf8');
  const dockerfile = await readFile(new URL('Dockerfile', root), 'utf8');
  const attributes = await readFile(new URL('.gitattributes', root), 'utf8');
  assert.equal(entrypoint.includes('\r'), false);
  assert.match(entrypoint, /^#!\/usr\/bin\/env bash\n/);
  assert.match(dockerfile, /MIHOMO_ARCH=amd64-compatible/);
  assert.match(dockerfile, /sed -i 's\/\\r\$\/\/' \/usr\/local\/bin\/easynet-entrypoint/);
  assert.match(attributes, /\*\.sh text eol=lf/);
});
