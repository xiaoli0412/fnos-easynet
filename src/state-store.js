import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';
import { MODES, createDefaultState, isValidProviderId, writeFileAtomic } from './profile.js';

function normalizeState(raw, filePath) {
  if (!raw || typeof raw !== 'object' || raw.version !== 1) {
    throw new AppError(`状态文件格式不受支持：${filePath}`, { status: 500, code: 'STATE_CORRUPT' });
  }
  if (!MODES.includes(raw.mode)) {
    throw new AppError(`状态文件包含未知模式：${raw.mode}`, { status: 500, code: 'STATE_CORRUPT' });
  }
  if (!Array.isArray(raw.subscriptions)) {
    throw new AppError('状态文件缺少 subscriptions 数组。', { status: 500, code: 'STATE_CORRUPT' });
  }
  const seen = new Set();
  const subscriptions = raw.subscriptions.map((item) => {
    if (!item || !isValidProviderId(item.id) || seen.has(item.id)) {
      throw new AppError('状态文件包含重复或非法的订阅标识。', { status: 500, code: 'STATE_CORRUPT' });
    }
    seen.add(item.id);
    if (typeof item.name !== 'string' || typeof item.url !== 'string' || typeof item.createdAt !== 'string') {
      throw new AppError('状态文件包含不完整的订阅记录。', { status: 500, code: 'STATE_CORRUPT' });
    }
    return { id: item.id, name: item.name, url: item.url, createdAt: item.createdAt };
  });
  return { version: 1, mode: raw.mode, subscriptions };
}

export class StateStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.state = null;
  }

  async load({ create = true } = {}) {
    if (this.state) return structuredClone(this.state);
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    let parsed;
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      parsed = normalizeState(JSON.parse(raw), this.filePath);
    } catch (error) {
      if (error.code === 'ENOENT' && create) {
        parsed = createDefaultState();
        await writeFileAtomic(this.filePath, `${JSON.stringify(parsed, null, 2)}\n`);
      } else if (error instanceof SyntaxError) {
        throw new AppError(`状态文件不是有效的 JSON：${this.filePath}`, {
          status: 500,
          code: 'STATE_CORRUPT',
          cause: error,
        });
      } else {
        throw error;
      }
    }
    this.state = parsed;
    return structuredClone(this.state);
  }

  current() {
    if (!this.state) throw new Error('StateStore.load() must complete before current() is called');
    return structuredClone(this.state);
  }

  async save(next) {
    const validated = normalizeState(next, this.filePath);
    await writeFileAtomic(this.filePath, `${JSON.stringify(validated, null, 2)}\n`);
    this.state = validated;
    return structuredClone(validated);
  }
}
