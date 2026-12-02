import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import packageInfo from '../package.json' with { type: 'json' };
import { createAdminEntry } from './admin-entry.mjs';
import { actions, categories, openStore, RequestError, today } from './store.mjs';
import { languages, normalizeWord, openDictionary } from './dictionary.mjs';
import { createReadingApi } from './reading-api.mjs';
import { createAppUpdates } from './app-updates.mjs';

const loopback = '127.0.0.1';
const maxImageBytes = 5 * 1024 * 1024;
const maxFileBytes = 10 * 1024 * 1024;
const encodedLimit = (bytes) => 4 * Math.ceil(bytes / 3);
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const tokenPattern = /^[a-zA-Z0-9_-]{43}$/;
const usernamePattern = /^[a-z][a-z0-9_.-]{2,31}$/;
const scryptAsync = promisify(scrypt);
const roleNames = { child: '子女', parent: '家长', admin: '管理员' };
const appPage = ['index.html', 'text/html; charset=utf-8'];
const files = new Map([
  ['/', appPage],
  ['/child/', appPage],
  ['/parent/', appPage],
  ['/admin/', appPage],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/vocabulary.js', ['vocabulary.js', 'text/javascript; charset=utf-8']],
  ['/vocabulary-points.js', ['vocabulary-points.js', 'text/javascript; charset=utf-8']],
  ['/record-management.js', ['record-management.js', 'text/javascript; charset=utf-8']],
  ['/request-id.js', ['request-id.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/icon.svg', ['icon.svg', 'image/svg+xml']],
  ['/reading/', ['reading/index.html', 'text/html; charset=utf-8']],
  ['/reading/app.js', ['reading/app.js', 'text/javascript; charset=utf-8']],
  ['/reading/views.js', ['reading/views.js', 'text/javascript; charset=utf-8']],
  ['/reading/styles.css', ['reading/styles.css', 'text/css; charset=utf-8']],
  ['/reading/manifest.webmanifest', ['reading/manifest.webmanifest', 'application/manifest+json']],
  ['/reading/sw.js', ['reading/sw.js', 'text/javascript; charset=utf-8']],
  ['/reading/icon-192.png', ['reading/icon-192.png', 'image/png']],
  ['/reading/icon-512.png', ['reading/icon-512.png', 'image/png']],
  ['/reading/tide-letters.webp', ['reading/tide-letters.webp', 'image/webp']],
]);

function parsePublicOrigin(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password) {
      return url;
    }
  } catch {
    // The message below tells the operator how to supply the origin.
  }
  throw new Error('REWARDS_PUBLIC_ORIGIN 请填写完整的 HTTPS 源，例如 https://rewards.example.com。');
}

function parseLanAddress(value) {
  if (!value) return null;
  if (isIP(value) === 4) {
    const [first, second] = value.split('.').map(Number);
    if (first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168)) {
      return value;
    }
  }
  throw new Error('REWARDS_LAN_IP 请填写本机的私有 IPv4 地址，例如 192.168.0.13。');
}

function reply(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function jsonBody(request, limit = 16 * 1024) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new RequestError(415, '请求格式应为 JSON。');
  }
  if (Number(request.headers['content-length']) > limit) {
    request.resume();
    throw new RequestError(413, '请求超出大小限制，请检查文件大小。');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw new RequestError(413, '请求超出大小限制，请检查文件大小。');
    }
    chunks.push(chunk);
  }
  try {
    const result = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
    if (result && typeof result === 'object' && !Array.isArray(result)) return result;
  } catch {
    // Malformed JSON and non-object bodies are handled the same way.
  }
  throw new RequestError(400, '无法读取提交内容。');
}

function text(value, label, max, required = true) {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if ((required && !normalized) || normalized.length > max || (value != null && typeof value !== 'string')) {
    throw new RequestError(400, `${label}须为${required ? ' 1 至' : '最多'} ${max} 个字符。`);
  }
  return normalized;
}

function integer(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RequestError(400, `${label}须为 ${min} 至 ${max} 之间的整数。`);
  }
  return value;
}

function requestId(value) {
  if (typeof value !== 'string' || !idPattern.test(value)) throw new RequestError(400, '记录编号格式有误。');
  return value;
}

function account(body) {
  const username = text(body.username, '登录名', 32).toLowerCase();
  if (!usernamePattern.test(username)) {
    throw new RequestError(400, '登录名须以英文字母开头，使用 3 至 32 个字母、数字、点、横线或下划线。');
  }
  return { username, name: text(body.name, '昵称', 24) };
}

function newPassword(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128 || !value.trim()) {
    throw new RequestError(400, '密码须为 12 至 128 个字符。');
  }
  return value;
}

function uploadBytes(value, maximum, label) {
  const limitMessage = `${label}大小须在 ${maximum / (1024 * 1024)} MB 以内。`;
  if (typeof value !== 'string') throw new RequestError(400, `无法读取${label}，请重新选择文件。`);
  if (value.length > encodedLimit(maximum)) throw new RequestError(413, limitMessage);
  if (value.length % 4 || (value && !/^[a-zA-Z0-9+/]+={0,2}$/.test(value))) {
    throw new RequestError(400, `无法读取${label}，请重新选择文件。`);
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > maximum) throw new RequestError(413, limitMessage);
  return bytes;
}

function activityFile(value) {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new RequestError(400, '附件格式有误。');
  const filename = text(value.filename, '文件名', 255).toWellFormed().replace(/[\\/\x00-\x1f\x7f]/g, '_');
  return { filename, bytes: uploadBytes(value.base64, maxFileBytes, '附件') };
}

function screenshot(value) {
  if (typeof value !== 'string' || !value) throw new RequestError(400, '请上传这一环节的截图。');
  const bytes = uploadBytes(value, maxImageBytes, '截图');
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      && bytes.toString('ascii', 12, 16) === 'IHDR') {
    return { type: 'image/png', bytes };
  }
  if (bytes.length > 4 && bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
      && bytes.readUInt16BE(bytes.length - 2) === 0xffd9) {
    return { type: 'image/jpeg', bytes };
  }
  if (bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
      && bytes.readUInt32LE(4) === bytes.length - 8) {
    return { type: 'image/webp', bytes };
  }
  throw new RequestError(400, '截图须为 PNG、JPEG 或 WebP 图片。');
}

async function imageBody(request) {
  return jsonBody(request, encodedLimit(maxImageBytes) + 16 * 1024);
}

function requireRole(user, role) {
  if (user.role !== role) {
    throw new RequestError(403, `此操作须由${roleNames[role]}完成。`);
  }
}

function language(value) {
  if (typeof value !== 'string' || !Object.hasOwn(languages, value)) throw new RequestError(400, '请选择支持的语言。');
  return value;
}

function vocabularyCard(body) {
  if (!Array.isArray(body.terms) || !body.terms.length || body.terms.length > Object.keys(languages).length) {
    throw new RequestError(400, '请填写单词和语言。');
  }
  const terms = body.terms.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new RequestError(400, '单词格式有误。');
    const code = language(entry.language);
    const term = text(entry.term, '单词', 120);
    if (!normalizeWord(term) || (entry.learn != null && typeof entry.learn !== 'boolean')) {
      throw new RequestError(400, '请填写有效的单词。');
    }
    return { language: code, term, learn: code !== 'zh' && entry.learn === true };
  });
  const codes = new Set(terms.map((term) => term.language));
  const primaryLanguage = language(body.primaryLanguage);
  if (codes.size !== terms.length) throw new RequestError(400, '每种语言填写一次。');
  if (!codes.has(primaryLanguage)) throw new RequestError(400, '请填写查询语言中的单词。');
  if (terms.every(({ language }) => language === 'zh')) throw new RequestError(400, '请至少填写一种外语。');
  return { id: requestId(body.id), cardId: body.cardId ? requestId(body.cardId) : null, terms, primaryLanguage };
}

function activityValues(body, minPoints = 1, maxPoints = 10_000) {
  if (typeof body.category !== 'string' || !Object.hasOwn(categories, body.category)) throw new RequestError(400, '请选择任务类别。');
  const day = typeof body.day === 'string' ? body.day : '';
  const date = new Date(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(date.getTime())
      || date.toISOString().slice(0, 10) !== day || day > today()) {
    throw new RequestError(400, '请选择今天或更早的有效日期。');
  }
  const completionTime = body.completionTime ?? null;
  if (completionTime !== null && (typeof completionTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(completionTime))) {
    throw new RequestError(400, '请填写有效的完成时间，精确到分钟。');
  }
  return {
    category: body.category,
    otherLabel: body.category === 'other' ? text(body.otherLabel, '自定义类别', 40, false) : '',
    title: text(body.title, '任务名称', 80), day, completionTime,
    points: integer(body.points, '积分', minPoints, maxPoints),
    note: text(body.note, '备注', 300, false),
  };
}

export async function createRewardsServer({
  database, publicOrigin, lanAddress,
  appUpdatesDirectory = fileURLToPath(new URL('../data/app-updates/', import.meta.url)),
  adminEntryFile = new URL('../data/admin-entry.json', import.meta.url),
} = {}) {
  const external = parsePublicOrigin(publicOrigin);
  const lan = parseLanAddress(lanAddress);
  if (external && lan) throw new Error('REWARDS_PUBLIC_ORIGIN 和 REWARDS_LAN_IP 只能设置其中一项。');
  const localSetup = !external && !lan;
  const store = await openStore(database);
  if (!localSetup && !await store.initialized()) {
    await store.close();
    const mode = external ? 'HTTPS 反向代理' : '内网试验';
    throw new Error(`请先在本机模式创建管理员账号，再启动${mode}模式。`);
  }
  const dictionary = openDictionary();
  const reading = createReadingApi(store.reading, { jsonBody, encodedLimit, uploadBytes, text, integer, requestId, reply });
  const appUpdates = createAppUpdates(appUpdatesDirectory, reply);
  const adminEntry = createAdminEntry(adminEntryFile);

  const cookieName = external ? '__Host-rewards_session' : 'rewards_session';
  const entryCookie = external ? '__Host-rewards_admin_entry' : 'rewards_admin_entry';
  const loginAttempts = new Map();
  const entryAttempts = new Map();
  let activeHashes = 0;

  async function derive(password, salt) {
    if (activeHashes >= 4) throw new RequestError(429, '登录服务暂时繁忙，请稍后再试。');
    activeHashes += 1;
    try {
      return await scryptAsync(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
    } finally {
      activeHashes -= 1;
    }
  }

  async function passwordHash(password) {
    const salt = randomBytes(16);
    const derived = await derive(password, salt);
    return `${salt.toString('hex')}:${derived.toString('hex')}`;
  }

  async function verifyPassword(password, encoded) {
    const [salt, expected] = encoded ? encoded.split(':').map((part) => Buffer.from(part, 'hex'))
      : [Buffer.alloc(16), Buffer.alloc(64)];
    const actual = await derive(password, salt);
    return timingSafeEqual(actual, expected) && Boolean(encoded);
  }

  function throttle(request, attempts = loginAttempts, limit = 20) {
    const forwarded = request.headers['x-forwarded-for'];
    const address = external && typeof forwarded === 'string' && isIP(forwarded) ? forwarded : request.socket.remoteAddress;
    const now = Date.now();
    const previous = attempts.get(address);
    if (previous?.until > now) {
      if (previous.count >= limit) throw new RequestError(429, '尝试次数过多，请稍后再试。');
      previous.count += 1;
      return address;
    }
    if (attempts.size >= 2048) attempts.delete(attempts.keys().next().value);
    attempts.set(address, { count: 1, until: now + 15 * 60 * 1000 });
    return address;
  }

  function sessionToken(request, name) {
    const cookie = request.headers.cookie?.split(';').map((part) => part.trim())
      .find((part) => part.startsWith(`${name}=`));
    const token = cookie?.slice(name.length + 1);
    return tokenPattern.test(token ?? '') ? token : null;
  }

  async function profileSession(request, profile) {
    // Old cookies still work at the entry matching their account's role.
    for (const name of [`${cookieName}_${profile}`, cookieName]) {
      const token = sessionToken(request, name);
      const user = token ? await store.userBySession(token) : null;
      if (user?.role === profile) return { token, user };
    }
    return {};
  }

  function setCookie(response, name, session) {
    const { token, maxAge } = session ?? { token: '', maxAge: 0 };
    const secure = external ? '; Secure' : '';
    response.appendHeader('Set-Cookie', `${name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`);
  }

  function setSession(response, profile, session) {
    setCookie(response, `${cookieName}_${profile}`, session);
  }

  function entryRequired(response) {
    return reply(response, 403, { error: '请先验证管理入口密码。', code: 'admin_entry_required' });
  }

  async function route(request, response) {
    const origin = external ?? new URL(`http://${lan ?? loopback}:${server.address().port}`);
    if (request.headers.host?.toLowerCase() !== origin.host
        || (external && request.headers['x-forwarded-proto'] !== 'https')) {
      throw new RequestError(421, '请从配置的入口地址访问。');
    }
    if (!request.url?.startsWith('/') || request.url.startsWith('//')) throw new RequestError(400, '请求地址有误。');
    const { pathname, searchParams } = new URL(request.url, origin);
    const method = request.method;

    if (method === 'GET' && pathname === '/healthz') return reply(response, 200, { ok: true });
    if (await appUpdates(method, pathname, response)) return;
    const entryToken = sessionToken(request, entryCookie);
    if (method === 'GET' && ['/admin', '/admin/'].includes(pathname) && !await adminEntry.allows(entryToken)) {
      response.writeHead(303, { Location: '/' });
      return response.end();
    }
    if (method === 'GET' && ['/parent', '/admin', '/reading'].includes(pathname)) {
      response.writeHead(308, { Location: `${pathname}/` });
      return response.end();
    }
    if (method === 'GET' && files.has(pathname)) {
      const [name, type] = files.get(pathname);
      const body = await readFile(new URL(`../public/${name}`, import.meta.url));
      response.writeHead(200, { 'Content-Type': type });
      return response.end(body);
    }
    const scoped = pathname.match(/^\/(?:(parent|admin)\/)?api\/(.+)$/);
    if (!scoped) throw new RequestError(404, '页面不存在。');
    if (method !== 'GET' && method !== 'POST') throw new RequestError(405, '请求方法不可用。');
    if (method === 'POST' && request.headers.origin !== origin.origin) {
      throw new RequestError(403, '请求来源有误，请从应用页面提交。');
    }

    const [, profile = 'child', routeName] = scoped;
    const apiPath = `/api/${routeName}`;
    if (profile === 'admin' && !await adminEntry.allows(entryToken)) return entryRequired(response);
    if (profile === 'child' && pathname === '/api/about' && method === 'GET') {
      return reply(response, 200, { version: packageInfo.version });
    }
    if (profile === 'child' && pathname === '/api/admin-entry' && method === 'POST') {
      const address = throttle(request, entryAttempts, 10);
      const { password } = await jsonBody(request, 4096);
      const permit = await adminEntry.unlock(password);
      entryAttempts.delete(address);
      const { token } = await profileSession(request, 'admin');
      if (token) await store.endSession(token);
      adminEntry.lock(entryToken);
      setCookie(response, entryCookie, permit);
      setSession(response, 'admin', null);
      return reply(response, 200, { ok: true });
    }

    const { token, user } = await profileSession(request, profile);
    const endpoint = `${method} ${apiPath}`;

    switch (endpoint) {
      case 'GET /api/session': {
        const needsSetup = localSetup && !await store.initialized();
        const needsAdminUpgrade = profile === 'admin' && !user && !needsSetup
          && Boolean((await profileSession(request, 'child')).user?.legacy_admin);
        return reply(response, 200, {
          user: user ? store.publicUser(user) : null,
          needsSetup,
          ...(needsAdminUpgrade ? { needsAdminUpgrade } : {}),
        });
      }
      case 'POST /api/setup': {
        if (!localSetup || profile !== 'admin' || await store.initialized()) throw new RequestError(409, '请从本机管理后台进行首次初始化。');
        throttle(request);
        const body = await jsonBody(request);
        const result = await store.setup({ ...account(body), passwordHash: await passwordHash(newPassword(body.password)) });
        setSession(response, profile, result.session);
        return reply(response, 201, { user: result.user });
      }
      case 'POST /api/login': {
        throttle(request);
        const body = await jsonBody(request);
        const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
        const password = typeof body.password === 'string' ? body.password : '';
        if (password.length > 128) throw new RequestError(401, '登录名或密码有误。');
        const existing = usernamePattern.test(username) ? await store.userByUsername(username) : null;
        const passwordForProfile = existing?.role === profile ? existing.password_hash : null;
        if (!(await verifyPassword(password, passwordForProfile))) {
          throw new RequestError(401, `登录信息有误，请检查${roleNames[profile]}账号和密码。`);
        }
        const session = await store.makeSession(existing.id, existing.password_hash);
        if (token) await store.endSession(token);
        setSession(response, profile, session);
        return reply(response, 200, { user: store.publicUser(existing) });
      }
      case 'POST /api/join': {
        if (profile === 'admin') throw new RequestError(403, '管理员账号由初始化流程创建。');
        throttle(request);
        const body = await jsonBody(request);
        if (typeof body.invite !== 'string' || !tokenPattern.test(body.invite) || !await store.inviteValid(body.invite, profile)) {
          throw new RequestError(410, '邀请链接已过期或已使用。');
        }
        const result = await store.join(body.invite, profile, { ...account(body), passwordHash: await passwordHash(newPassword(body.password)) });
        if (token) await store.endSession(token);
        setSession(response, profile, result.session);
        return reply(response, 201, { user: result.user });
      }
      case 'POST /api/family/create-admin': {
        const legacy = profile === 'admin' ? (await profileSession(request, 'child')).user : user;
        if (!legacy?.legacy_admin || profile === 'parent') {
          throw new RequestError(403, '只有原子女管理员可以创建独立管理员。');
        }
        if (profile === 'child' && !await adminEntry.allows(entryToken)) return entryRequired(response);
        throttle(request);
        const body = await jsonBody(request);
        const session = await store.createAdmin(legacy.id, { ...account(body), passwordHash: await passwordHash(newPassword(body.password)) });
        setSession(response, 'admin', session);
        return reply(response, 201, { ok: true });
      }
      case 'POST /api/logout':
        if (token) await store.endSession(token);
        setSession(response, profile, null);
        if (profile === 'admin') {
          adminEntry.lock(entryToken);
          setCookie(response, entryCookie, null);
        }
        return reply(response, 200, { ok: true });
    }

    if (!user) throw new RequestError(401, `请登录${roleNames[profile]}账号后再操作。`);
    const expectedUser = request.headers['x-rewards-user'];
    const readingPath = apiPath === '/api/reading' || apiPath.startsWith('/api/reading/');
    if ((method === 'POST' || readingPath) && expectedUser !== undefined && expectedUser !== user.id) {
      throw new RequestError(409, '此页面的登录账号已切换，请刷新后重试。');
    }

    if (readingPath) {
      requireRole(user, 'child');
      return reading(request, response, user, apiPath, searchParams);
    }

    switch (endpoint) {
      case 'GET /api/dashboard': {
        if (profile === 'admin') throw new RequestError(403, '请从子女或家长入口查看积分。');
        const childId = searchParams.has('child') ? requestId(searchParams.get('child')) : null;
        const exchangeId = searchParams.has('exchange') ? requestId(searchParams.get('exchange')) : null;
        return reply(response, 200, await store.dashboard(user, { childId, exchangeId }));
      }
      case 'GET /api/family':
        requireRole(user, 'admin');
        return reply(response, 200, await store.family());
      case 'GET /api/records': {
        requireRole(user, 'admin');
        const childId = searchParams.has('child') ? requestId(searchParams.get('child')) : null;
        const data = await store.dashboard(user, { childId });
        const vocabulary = data.child ? await store.vocabulary.list(data.child) : null;
        return reply(response, 200, { ...data, vocabulary });
      }
      case 'GET /api/vocabulary':
        requireRole(user, 'child');
        return reply(response, 200, await store.vocabulary.list(user));
      case 'GET /api/vocabulary/lookup': {
        if (user.role === 'parent') requireRole(user, 'child');
        const source = language(searchParams.get('source'));
        const term = text(searchParams.get('term'), '查询词', 120);
        const targets = [...new Set((searchParams.get('targets') || '').split(',').filter(Boolean).map(language))]
          .filter((target) => target !== source);
        return reply(response, 200, dictionary.lookup(source, term, targets));
      }
      case 'POST /api/vocabulary/cards': {
        requireRole(user, 'child');
        const body = await jsonBody(request);
        return reply(response, 201, await store.vocabulary.save(user, vocabularyCard(body)));
      }
      case 'POST /api/vocabulary/reviews': {
        requireRole(user, 'child');
        const body = await jsonBody(request);
        if (!Array.isArray(body.cardIds) || !body.cardIds.length || body.cardIds.length > 100) {
          throw new RequestError(400, '每次请选择 1 至 100 张单词卡。');
        }
        const cardIds = [...new Set(body.cardIds.map(requestId))];
        const pointsPerWord = body.pointsPerWord == null ? undefined : integer(body.pointsPerWord, '每词复习积分', 0, 100);
        const result = await store.vocabulary.review(user, { id: requestId(body.id), cardIds, pointsPerWord });
        return reply(response, 201, result);
      }
      case 'POST /api/family/vocabulary-rules': {
        requireRole(user, 'admin');
        const body = await jsonBody(request);
        await store.vocabulary.setRules({
          newLanguagePoints: integer(body.newLanguagePoints, '首门外语积分', 0, 100),
          reviewPoints: integer(body.reviewPoints, '每词复习积分', 0, 100),
        });
        return reply(response, 200, { ok: true });
      }
      case 'POST /api/family/rate': {
        requireRole(user, 'admin');
        const body = await jsonBody(request);
        await store.setRate(integer(body.rateCents, '每积分金额（分）', 1, 10000));
        return reply(response, 200, { ok: true });
      }
      case 'POST /api/family/invite': {
        requireRole(user, 'admin');
        const { role } = await jsonBody(request);
        if (role !== 'child' && role !== 'parent') throw new RequestError(400, '请选择邀请子女或家长。');
        return reply(response, 201, await store.issueInvite(role));
      }
      case 'POST /api/family/revoke': {
        requireRole(user, 'admin');
        const body = await jsonBody(request);
        await store.revokeInvite(requestId(body.id));
        return reply(response, 200, { ok: true });
      }
      case 'POST /api/family/users': {
        requireRole(user, 'admin');
        throttle(request);
        const body = await jsonBody(request);
        if (body.role !== 'child' && body.role !== 'parent') throw new RequestError(400, '请选择子女或家长角色。');
        const newUser = await store.createUser({ ...account(body), passwordHash: await passwordHash(newPassword(body.password)) }, body.role);
        return reply(response, 201, { user: newUser });
      }
      case 'POST /api/password': {
        throttle(request);
        const body = await jsonBody(request);
        const password = newPassword(body.password);
        if (typeof body.current !== 'string' || body.current.length > 128
            || !(await verifyPassword(body.current, user.password_hash))) {
          throw new RequestError(400, '当前密码有误。');
        }
        setSession(response, profile, await store.changePassword(user, await passwordHash(password)));
        return reply(response, 200, { ok: true });
      }
      case 'POST /api/activities': {
        requireRole(user, 'child');
        const body = await jsonBody(request, encodedLimit(maxFileBytes) + 16 * 1024);
        const id = await store.addActivity(user, { id: requestId(body.id), ...activityValues(body) }, activityFile(body.file));
        return reply(response, 201, { id });
      }
      case 'POST /api/redemptions': {
        requireRole(user, 'child');
        const body = await imageBody(request);
        const id = await store.requestRedemption(user, {
          id: requestId(body.id),
          points: integer(body.points, '申请积分', 1, 100000000),
          rateCents: integer(body.rateCents, '兑换比例', 1, 10000),
          note: text(body.note, '备注', 300, false),
        }, screenshot(body.screenshot));
        return reply(response, 201, { id });
      }
    }

    const recordAction = apiPath.match(/^\/api\/records\/(points|tasks|vocabulary|redemptions)$/);
    if (method === 'POST' && recordAction) {
      requireRole(user, 'admin');
      const body = await jsonBody(request);
      const kind = recordAction[1];
      const childId = requestId(body.childId);
      const command = {
        id: requestId(body.id), childId, targetId: kind === 'points' ? childId : requestId(body.targetId),
        reason: text(body.reason, '修改说明', 300, false),
      };
      switch (kind) {
        case 'points': {
          const delta = integer(body.delta, '调整积分', -100000000, 100000000);
          if (delta === 0) throw new RequestError(400, '调整积分须为非零整数。');
          await store.records.adjustPoints(user, command, delta);
          break;
        }
        case 'tasks': {
          const expectedPoints = integer(body.expectedPoints, '原任务积分', 0, 2_147_483_647);
          await store.records.editTask(user, command, activityValues(body, 0, Math.max(10_000, expectedPoints)), expectedPoints);
          break;
        }
        case 'vocabulary':
          await store.records.editVocabulary(user, command, {
            ...vocabularyCard({ ...body, cardId: command.targetId }),
            updatedAt: text(body.updatedAt, '单词卡更新时间', 24),
          });
          break;
        case 'redemptions':
          await store.records.editRedemption(user, command,
            integer(body.points, '兑换积分', 1, 100000000), integer(body.revision, '兑换版本', 1, 1000000000));
          break;
      }
      return reply(response, 200, { id: command.id });
    }

    const accountAction = apiPath.match(/^\/api\/family\/users\/([a-f0-9-]+)\/(name|delete)$/);
    if (method === 'POST' && accountAction) {
      requireRole(user, 'admin');
      const id = requestId(accountAction[1]);
      if (accountAction[2] === 'name') {
        const body = await jsonBody(request);
        await store.renameUser(id, text(body.name, '昵称', 24));
      } else {
        await store.deleteUser(id);
      }
      return reply(response, 200, { ok: true });
    }

    const attachment = apiPath.match(/^\/api\/activities\/([a-f0-9-]+)\/file$/);
    if (method === 'GET' && attachment) {
      const file = await store.activityFile(user, requestId(attachment[1]));
      if (!file) throw new RequestError(404, '找不到任务附件。');
      const encodedName = encodeURIComponent(file.filename).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': file.bytes.byteLength,
        'Content-Disposition': `attachment; filename="attachment"; filename*=UTF-8''${encodedName}`,
      });
      return response.end(file.bytes);
    }

    const proof = apiPath.match(/^\/api\/evidence\/([a-f0-9-]+)$/);
    if (method === 'GET' && proof) {
      const image = await store.screenshot(user, requestId(proof[1]));
      if (!image) throw new RequestError(404, '找不到截图。');
      response.writeHead(200, {
        'Content-Type': image.type,
        'Content-Length': image.bytes.byteLength,
        'Content-Disposition': 'inline',
      });
      return response.end(image.bytes);
    }

    const transition = apiPath.match(/^\/api\/redemptions\/([a-f0-9-]+)\/(approve|reject|transfer|receive)$/);
    if (method === 'POST' && transition) {
      const action = actions[transition[2]];
      requireRole(user, action.role);
      const body = await (action.evidence ? imageBody(request) : jsonBody(request));
      await store.advanceRedemption(user, requestId(transition[1]), action, text(body.note, '备注', 300, false),
        action.evidence ? screenshot(body.screenshot) : null, integer(body.revision ?? 1, '兑换版本', 1, 1000000000));
      return reply(response, 200, { ok: true });
    }

    throw new RequestError(404, '请求的功能不存在。');
  }

  const server = createServer({ requestTimeout: 60_000, headersTimeout: 10_000, maxHeaderSize: 8192 }, (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    if (external) response.setHeader('Strict-Transport-Security', 'max-age=31536000');
    route(request, response).catch((error) => {
      if (response.destroyed) return;
      if (response.headersSent) return response.destroy();
      if (error instanceof RequestError) return reply(response, error.status, { error: error.message });
      console.error(error);
      reply(response, 500, { error: '操作暂时无法完成，请稍后重试。' });
    });
  });
  server.on('close', () => {
    dictionary.close();
    store.close().catch((error) => console.error(error.message));
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const port = Number(process.env.REWARDS_PORT ?? 3210);
    integer(port, 'REWARDS_PORT', 1024, 65535);
    const publicOrigin = process.env.REWARDS_PUBLIC_ORIGIN;
    const lanAddress = process.env.REWARDS_LAN_IP;
    const server = await createRewardsServer({ publicOrigin, lanAddress });
    const listenAddress = lanAddress || loopback;
    server.once('error', (error) => {
      console.error(`启动失败 ${error.message}`);
      process.exitCode = 1;
      server.close();
    });
    server.listen(port, listenAddress, () => {
      if (publicOrigin) console.log(`HTTPS 入口 ${publicOrigin} · 反代后端 ${loopback}:${port}`);
      else console.log(`${lanAddress ? '内网' : '本机'}入口 http://${listenAddress}:${port}`);
    });
    const stop = () => server.close();
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
    if (process.env.REWARDS_TRAY_LAUNCHER === '1') {
      process.stdin.once('end', stop);
      process.stdin.resume();
      server.once('close', () => process.stdin.destroy());
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
