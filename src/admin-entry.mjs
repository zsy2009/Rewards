import { pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { RequestError } from './domain.mjs';

const derive = promisify(pbkdf2);
const lifetime = 2 * 60 * 60;

export function createAdminEntry(file) {
  const permits = new Map();
  let checking = 0;

  async function settings() {
    try {
      const data = JSON.parse(await readFile(file, 'utf8'));
      if (typeof data?.salt === 'string' && /^[a-f0-9]{32}$/u.test(data.salt)
          && typeof data.hash === 'string' && /^[a-f0-9]{64}$/u.test(data.hash)) return data;
    } catch {
      // A missing or unreadable local file keeps the administrative entry locked.
    }
    return null;
  }

  return {
    async allows(token) {
      const permit = permits.get(token);
      if (!permit) return false;
      const current = await settings();
      if (permit.expiresAt > Date.now() && current?.hash === permit.hash && permits.has(token)) return true;
      permits.delete(token);
      return false;
    },
    async unlock(password) {
      if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
        throw new RequestError(401, '管理入口密码有误。');
      }
      if (checking >= 4) throw new RequestError(429, '验证暂时繁忙，请稍后再试。');
      checking += 1;
      try {
        const current = await settings();
        if (!current) throw new RequestError(503, '请在 Windows 的家庭积分启动器中设置管理入口密码。');
        const actual = await derive(password, Buffer.from(current.salt, 'hex'), 600_000, 32, 'sha256');
        if (!timingSafeEqual(actual, Buffer.from(current.hash, 'hex'))) {
          throw new RequestError(401, '管理入口密码有误。');
        }
        if ((await settings())?.hash !== current.hash) {
          throw new RequestError(409, '管理入口密码刚刚更换，请重新输入。');
        }
        const now = Date.now();
        for (const [token, permit] of permits) {
          if (permit.expiresAt <= now) permits.delete(token);
        }
        if (permits.size >= 1024) permits.delete(permits.keys().next().value);
        const token = randomBytes(32).toString('base64url');
        permits.set(token, { hash: current.hash, expiresAt: now + lifetime * 1000 });
        return { token, maxAge: lifetime };
      } finally {
        checking -= 1;
      }
    },
    lock(token) { permits.delete(token); },
  };
}
