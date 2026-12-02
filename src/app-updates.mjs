import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { RequestError } from './domain.mjs';

const updatePath = '/api/app-update';
const apkPath = /^\/api\/app-update\/([1-9][0-9]{0,9})\/apk$/;
const apkType = 'application/vnd.android.package-archive';
const maxApkSize = 128 * 1024 * 1024;
const versionNamePattern = /^[0-9][A-Za-z0-9.+_-]{0,63}$/;

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error instanceof SyntaxError) throw new RequestError(503, '更新版本暂不可用。');
    throw error;
  }
}

export function createAppUpdates(directory, reply) {
  async function openPublishedRelease(requestedCode) {
    const notice = await readJson(join(directory, 'notice.json'));
    if (notice === null || (requestedCode !== undefined && requestedCode !== notice.versionCode)) return null;
    const { versionCode, notes } = notice;
    if (!Number.isInteger(versionCode) || versionCode < 1 || versionCode > 2147483647
        || typeof notes !== 'string' || notes.length > 500) {
      throw new RequestError(503, '更新版本暂不可用。');
    }

    const archive = join(directory, 'releases', String(versionCode));
    const release = await readJson(join(archive, 'release.json'));
    if (release?.versionCode !== versionCode || typeof release.versionName !== 'string'
        || !versionNamePattern.test(release.versionName) || !Number.isInteger(release.size)
        || release.size < 1 || release.size > maxApkSize || typeof release.sha256 !== 'string'
        || !/^[0-9a-f]{64}$/.test(release.sha256)) {
      throw new RequestError(503, '更新版本暂不可用。');
    }

    let file;
    try {
      file = await open(join(archive, 'rewards.apk'), 'r');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      throw new RequestError(503, '更新安装包暂不可用。');
    }
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size !== release.size) throw new RequestError(503, '更新安装包暂不可用。');
      return { release: { versionCode, versionName: release.versionName, notes, size: release.size, sha256: release.sha256 }, file };
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  return async function appUpdates(method, pathname, response) {
    const download = pathname.match(apkPath);
    if (!download && pathname !== updatePath) return false;
    if (method !== 'GET') throw new RequestError(405, '请求方法不可用。');

    const published = await openPublishedRelease(download ? Number(download[1]) : undefined);
    if (!download) {
      await published?.file.close();
      reply(response, 200, { release: published?.release ?? null });
    } else {
      if (!published) throw new RequestError(404, '此版本当前未推送。');
      const { release, file } = published;
      try {
        response.writeHead(200, {
          'Content-Type': apkType,
          'Content-Length': release.size,
          'Content-Disposition': `attachment; filename="FamilyRewards-${release.versionCode}.apk"`,
        });
        await pipeline(file.createReadStream(), response);
      } finally {
        await file.close();
      }
    }
    return true;
  };
}
