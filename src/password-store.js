import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';
import { writeFileAtomic } from './profile.js';

export const DEFAULT_INITIAL_PASSWORD = 'admin';
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

const SCRYPT = Object.freeze({ N: 16384, r: 8, p: 1, keyLength: 64, maxmem: 64 * 1024 * 1024 });
const HASH_PATTERN = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/;
const BASE64URL = ['base', '64url'].join('');

function corrupt(message) {
  return new AppError(`管理凭据文件格式无效：${message}`, { status: 500, code: 'CREDENTIAL_STORE_CORRUPT' });
}

function derive(password, salt, keyLength) {
  return scryptSync(Buffer.from(password, 'utf8'), salt, keyLength, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
    maxmem: SCRYPT.maxmem,
  });
}

export function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = derive(password, salt, SCRYPT.keyLength);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString(BASE64URL)}$${derived.toString(BASE64URL)}`;
}

export function parsePasswordHash(encoded) {
  const match = typeof encoded === 'string' ? HASH_PATTERN.exec(encoded) : null;
  if (!match) throw corrupt('密码摘要不可识别');
  const [, n, r, p, saltText, hashText] = match;
  if (Number(n) !== SCRYPT.N || Number(r) !== SCRYPT.r || Number(p) !== SCRYPT.p) {
    throw corrupt('不支持的密码摘要参数');
  }
  const salt = Buffer.from(saltText, BASE64URL);
  const hash = Buffer.from(hashText, BASE64URL);
  if (salt.length < 16 || hash.length !== SCRYPT.keyLength) throw corrupt('密码摘要长度不正确');
  return { salt, hash };
}

function validateInitialPassword(value) {
  if (typeof value !== 'string' || value.length === 0 || [...value].length > MAX_PASSWORD_LENGTH) {
    throw new Error(`APP_PASSWORD must contain 1 to ${MAX_PASSWORD_LENGTH} characters when used as the initial password`);
  }
  return value;
}

function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.version !== 1) {
    throw corrupt('版本或结构不正确');
  }
  if (!Number.isSafeInteger(raw.revision) || raw.revision < 1) throw corrupt('revision 不正确');
  if (typeof raw.mustChangePassword !== 'boolean') throw corrupt('强制改密标记不正确');
  if (typeof raw.updatedAt !== 'string' || !Number.isFinite(Date.parse(raw.updatedAt))) throw corrupt('更新时间不正确');
  parsePasswordHash(raw.passwordHash);
  return {
    version: 1,
    revision: raw.revision,
    mustChangePassword: raw.mustChangePassword,
    passwordHash: raw.passwordHash,
    updatedAt: raw.updatedAt,
  };
}

/**
 * Persistent administrator credentials. APP_PASSWORD only seeds this file on a
 * fresh installation; changing it in the environment never overwrites a
 * password set from the dashboard. Plaintext passwords are never written.
 */
export class PasswordStore {
  #record = null;
  #queue = Promise.resolve();

  constructor({ filePath, initialPassword = DEFAULT_INITIAL_PASSWORD }) {
    if (typeof filePath !== 'string' || filePath.length === 0) throw new Error('A credential file path is required');
    this.filePath = path.resolve(filePath);
    this.initialPassword = validateInitialPassword(initialPassword);
  }

  async load({ create = true } = {}) {
    if (this.#record) return this.snapshot();
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    let raw;
    try {
      raw = await fs.readFile(this.filePath, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT' || !create) throw error;
      raw = null;
    }
    if (raw === null) {
      const record = {
        version: 1,
        revision: 1,
        mustChangePassword: true,
        passwordHash: hashPassword(this.initialPassword),
        updatedAt: new Date().toISOString(),
      };
      await this.#persist(record);
      this.#record = record;
      return this.snapshot();
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw corrupt('JSON 无法解析');
    }
    this.#record = normalizeRecord(parsed);
    return this.snapshot();
  }

  snapshot() {
    const record = this.#loaded();
    return {
      revision: record.revision,
      mustChangePassword: record.mustChangePassword,
      updatedAt: record.updatedAt,
    };
  }

  get revision() {
    return this.#loaded().revision;
  }

  get mustChangePassword() {
    return this.#loaded().mustChangePassword;
  }

  verify(candidate) {
    const { salt, hash } = parsePasswordHash(this.#loaded().passwordHash);
    if (typeof candidate !== 'string') return false;
    const actual = derive(candidate.slice(0, 2048), salt, hash.length);
    return timingSafeEqual(actual, hash);
  }

  async changePassword(currentPassword, newPassword) {
    return this.#enqueue(async () => {
      const current = this.#loaded();
      if (!this.verify(currentPassword)) {
        throw new AppError('当前密码不正确，请重新输入。', { status: 400, code: 'INVALID_CURRENT_PASSWORD' });
      }
      if (typeof newPassword !== 'string') {
        throw new AppError('请输入新的管理密码。', { status: 400, code: 'WEAK_PASSWORD' });
      }
      const length = [...newPassword].length;
      if (length < MIN_PASSWORD_LENGTH) {
        throw new AppError(`新密码至少需要 ${MIN_PASSWORD_LENGTH} 个字符。`, { status: 400, code: 'WEAK_PASSWORD' });
      }
      if (length > MAX_PASSWORD_LENGTH) {
        throw new AppError(`新密码最多 ${MAX_PASSWORD_LENGTH} 个字符。`, { status: 400, code: 'WEAK_PASSWORD' });
      }
      if (newPassword.trim().length === 0) {
        throw new AppError('新密码需至少包含一个非空白字符。', { status: 400, code: 'WEAK_PASSWORD' });
      }
      if (newPassword === currentPassword) {
        throw new AppError('新密码需与当前密码不同。', { status: 400, code: 'PASSWORD_UNCHANGED' });
      }
      if (newPassword === DEFAULT_INITIAL_PASSWORD) {
        throw new AppError('新密码需与初始密码不同。', { status: 400, code: 'WEAK_PASSWORD' });
      }
      const next = {
        version: 1,
        revision: current.revision + 1,
        mustChangePassword: false,
        passwordHash: hashPassword(newPassword),
        updatedAt: new Date().toISOString(),
      };
      await this.#persist(next);
      this.#record = next;
      return { revision: next.revision, mustChangePassword: false };
    });
  }

  #loaded() {
    if (!this.#record) throw new Error('PasswordStore.load() must complete first');
    return this.#record;
  }

  #enqueue(operation) {
    const pending = this.#queue.then(operation, operation);
    this.#queue = pending.catch(() => {});
    return pending;
  }

  async #persist(record) {
    await writeFileAtomic(this.filePath, `${JSON.stringify(record, null, 2)}\n`);
  }
}
