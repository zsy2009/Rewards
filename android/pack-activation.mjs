import { createCipheriv, createPrivateKey, randomBytes } from 'node:crypto';
import { open, writeFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';

const [profilePath, assetPath] = process.argv.slice(2);

try {
  const limit = 4096;
  const file = await open(profilePath, 'r');
  let plaintext;
  try {
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead > limit) throw new Error('Profile too large');
    plaintext = buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }

  const profile = JSON.parse(plaintext.toString('utf8').replace(/^\uFEFF/, ''));
  const origin = new URL(profile.origin);
  const hostKey = /^(\S+) ecdsa-sha2-nistp256 [A-Za-z0-9+/=]+$/.exec(profile.knownHost?.trim());
  if (profile.version !== 1 || !isIPv4(profile.server) || hostKey?.[1] !== profile.server ||
      !/^rewards-(?:phone|dev-[0-9a-f]{16})$/.test(profile.user ?? 'rewards-phone') ||
      origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' ||
      origin.search || origin.hash || origin.port === '0' || !profile.privateKey?.startsWith('-----BEGIN EC PRIVATE KEY-----') ||
      createPrivateKey(profile.privateKey).asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('Invalid relay profile');
  }

  const key = randomBytes(16);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  // The Android asset stores the nonce followed by ciphertext and the GCM tag.
  const asset = Buffer.concat([nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  await writeFile(assetPath, asset, { flag: 'wx' });
  process.stdout.write(key.toString('hex').toUpperCase().match(/.{8}/g).join('-') + '\n');
} catch {
  process.stderr.write('无法读取或封装家庭积分连接文件。\n');
  process.exitCode = 1;
}
