import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AppError } from '../src/errors.js';
import { DEFAULT_INITIAL_PASSWORD, PasswordStore } from '../src/password-store.js';

async function fixture(t, initialPassword = DEFAULT_INITIAL_PASSWORD) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'easynet-credential-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'easynet-auth.json');
  const store = new PasswordStore({ filePath, initialPassword });
  await store.load();
  return { directory, filePath, store };
}

test('fresh credentials use the initial admin password, persist only a salted scrypt digest, and require rotation', async (t) => {
  const { filePath, store } = await fixture(t);
  assert.equal(DEFAULT_INITIAL_PASSWORD, 'admin');
  assert.deepEqual({ revision: store.revision, mustChangePassword: store.mustChangePassword }, { revision: 1, mustChangePassword: true });
  assert.equal(store.verify('admin'), true);
  assert.equal(store.verify('ADMIN'), false);
  assert.equal(store.verify(''), false);
  assert.equal(store.verify(null), false);
  const raw = await fs.readFile(filePath, 'utf8');
  const record = JSON.parse(raw);
  assert.deepEqual(Object.keys(record).sort(), ['mustChangePassword', 'passwordHash', 'revision', 'updatedAt', 'version']);
  assert.equal(raw.includes('"admin"'), false);
  assert.match(record.passwordHash, /^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]{20,}\$[A-Za-z0-9_-]{80,}$/);
  if (process.platform !== 'win32') assert.equal((await fs.stat(filePath)).mode & 0o777, 0o600);
  const second = new PasswordStore({ filePath });
  await second.load();
  assert.equal(second.verify('admin'), true);
  assert.equal(second.mustChangePassword, true);
  const snapshot = second.snapshot();
  assert.equal(snapshot.revision, 1);
  assert.equal(snapshot.mustChangePassword, true);
  snapshot.revision = 999;
  assert.equal(second.revision, 1);
});

test('a changed password survives restart and takes precedence over the bootstrap environment value', async (t) => {
  const { filePath, store } = await fixture(t);
  const next = 'Harbor-light-48-cedar';
  const changed = await store.changePassword('admin', next);
  assert.deepEqual(changed, { revision: 2, mustChangePassword: false });
  assert.equal(store.mustChangePassword, false);
  assert.equal(store.verify(next), true);
  assert.equal(store.verify('admin'), false);
  assert.equal(store.verify(next.slice(0, -1)), false);
  const raw = await fs.readFile(filePath, 'utf8');
  assert.equal(raw.includes(next), false);
  assert.equal(JSON.parse(raw).mustChangePassword, false);

  const restarted = new PasswordStore({ filePath, initialPassword: ['different', 'seed'].join('-') });
  await restarted.load();
  assert.equal(restarted.revision, changed.revision);
  assert.equal(restarted.mustChangePassword, changed.mustChangePassword);
  assert.equal(restarted.verify(next), true);
  assert.equal(restarted.verify('another-bootstrap-value'), false);
  assert.equal(restarted.mustChangePassword, false);
});

test('password policy rejects wrong current passwords and weak replacements without mutating credentials', async (t) => {
  const { store } = await fixture(t);
  const rejected = async (currentPassword, newPassword, code) => {
    await assert.rejects(store.changePassword(currentPassword, newPassword), (error) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.code, code);
      return true;
    });
  };
  await rejected('wrong', 'Harbor-light-48-cedar', 'INVALID_CURRENT_PASSWORD');
  await rejected('admin', null, 'WEAK_PASSWORD');
  await rejected('admin', 'short', 'WEAK_PASSWORD');
  await rejected('admin', '        ', 'WEAK_PASSWORD');
  await rejected('admin', 'x'.repeat(129), 'WEAK_PASSWORD');
  await rejected('admin', 'admin', 'WEAK_PASSWORD');
  assert.deepEqual({ revision: store.revision, mustChange: store.mustChangePassword }, { revision: 1, mustChange: true });
  assert.equal(store.verify('admin'), true);

  const accepted = 'Harbor-light-48-cedar';
  await store.changePassword('admin', accepted);
  await rejected('admin', 'Another-valid-49-maple', 'INVALID_CURRENT_PASSWORD');
  await rejected(accepted, accepted, 'PASSWORD_UNCHANGED');
  await rejected(accepted, 'admin', 'WEAK_PASSWORD');
  assert.deepEqual({ revision: store.revision, mustChange: store.mustChangePassword }, { revision: 2, mustChange: false });
  assert.equal(store.verify(accepted), true);
});

test('an eight-character non-ASCII password is accepted and concurrent rotations serialize', async (t) => {
  const { store } = await fixture(t, 'seed-value');
  assert.equal(store.verify('seed-value'), true);
  assert.equal(store.verify('admin'), false);
  const first = '潮汐松果灯塔星云'; // eight Unicode code points
  const results = await Promise.allSettled([
    store.changePassword('seed-value', first),
    store.changePassword('seed-value', 'Second-distinct-pass-42'),
  ]);
  assert.equal(results.filter((entry) => entry.status === 'fulfilled').length, 1);
  const failure = results.find((entry) => entry.status === 'rejected');
  assert.equal(failure.reason.code, 'INVALID_CURRENT_PASSWORD');
  assert.equal(store.revision, 2);
  assert.equal(store.verify(first) || store.verify('Second-distinct-pass-42'), true);
});

test('a malformed credential file fails closed without exposing its stored digest', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'easynet-credential-corrupt-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'easynet-auth.json');
  await fs.writeFile(filePath, '{not-json', 'utf8');
  await assert.rejects(new PasswordStore({ filePath }).load(), (error) => error instanceof AppError && error.code === 'CREDENTIAL_STORE_CORRUPT');
  await fs.writeFile(filePath, JSON.stringify({ version: 1, revision: 1, mustChangePassword: false, passwordHash: 'not-a-valid-hash', updatedAt: new Date().toISOString() }), 'utf8');
  await assert.rejects(new PasswordStore({ filePath }).load(), (error) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'CREDENTIAL_STORE_CORRUPT');
    assert.equal(error.message.includes('not-a-valid-hash'), false);
    return true;
  });
});
