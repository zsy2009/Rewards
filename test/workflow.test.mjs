import assert from 'node:assert/strict';
import { createHash, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createRewardsServer } from '../src/server.mjs';
import { today } from '../src/store.mjs';
import { connect, createDatabase } from '../src/sql.mjs';
import { migrateFromSqlite } from '../src/migrate.mjs';

const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jwHcAAAAASUVORK5CYII=';
const adminAccount = { name: '管理员', username: 'admin', password: 'test-admin-password' };
const childAccount = { name: '学生', username: 'child', password: 'test-child-password' };
const parentAccount = { name: '家长', username: 'parent', password: 'test-parent-password' };
const entryPassword = 'test-admin-entry-password';

test('阅读按前台时间、实际页码和连续阅读规则计入家庭账本', async (t) => {
  const database = await testDatabase();
  const start = Date.parse('2026-03-01T09:00:00+08:00');
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const app = await launch(database.name);
  t.after(async () => {
    await app.close();
    await database.drop();
  });
  const admin = cookie(await app.call('/admin/api/setup', { body: adminAccount }));
  const childCreated = await app.call('/admin/api/family/users', { cookie: admin, body: { ...childAccount, role: 'child' } });
  assert.equal(childCreated.status, 201);
  const login = async () => cookie(await app.call('/api/login', { body: childAccount }));
  let child = await login();
  const prefix = '/api/reading';
  const post = async (path, body, status = 200) => {
    const response = await app.call(prefix + path, { cookie: child, body });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
  const get = async (path = '') => {
    const response = await app.call(prefix + path, { cookie: child });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  const credited = async () => (await (await app.call('/api/dashboard', { cookie: child })).json()).balance.earned;

  assert.equal((await app.call(prefix)).status, 401);
  assert.equal((await app.call('/admin' + prefix, { cookie: admin })).status, 403);
  const contents = '第一章 起点\n' + '甲'.repeat(600) + '\n第二章 远方\n' + '乙'.repeat(300);
  const data = { id: randomUUID(), filename: '旅程.txt', base64: Buffer.from(contents).toString('base64') };
  const { id: bookId } = await post('/import', data, 201);
  assert.deepEqual(await post('/import', { ...data, id: randomUUID() }, 201), { id: bookId, existing: true });
  const book = '/books/' + bookId;
  assert.deepEqual((await get(book)).chapters.map(({ firstPage, lastPage }) => [firstPage, lastPage]), [[1, 2], [3, 3]]);
  assert.equal((await get(book + '/pages/1')).words, 320);
  assert.equal((await get(book + '/pages/2')).words, 280);
  await post(book + '/position', { page: 3 });
  assert.equal((await get(book)).lastPage, 3);
  assert.equal(await credited(), 0);

  const visitId = randomUUID();
  const timed = (action, id, extra = {}, status = 200) => post(book + '/timer/' + action, { id, ...extra }, status);
  const unfinished = randomUUID();
  await timed('start', unfinished, { page: 1, visitId });
  t.mock.timers.tick(5_000);
  assert.equal((await timed('pulse', unfinished)).event, undefined);
  assert.equal((await timed('stop', unfinished, { save: true })).event, undefined);
  t.mock.timers.tick(29_000);
  await timed('pulse', unfinished, {}, 409);
  const stale = randomUUID();
  await timed('start', stale, { page: 1, visitId });
  t.mock.timers.tick(30_000);
  await timed('pulse', stale, {}, 409);
  assert.equal((await timed('stop', stale, { save: true })).event, undefined);
  const replacement = randomUUID();
  await timed('start', replacement, { page: 2, visitId: randomUUID() });
  await timed('pulse', stale, {}, 409);
  await timed('stop', replacement);
  assert.equal((await get()).wordsToday, 0);

  async function read(page, visit) {
    const id = randomUUID();
    await timed('start', id, { page, visitId: visit });
    for (let second = 5; second <= 25; second += 5) {
      t.mock.timers.tick(5_000);
      assert.equal((await timed('pulse', id)).event, undefined);
    }
    t.mock.timers.tick(4_999);
    assert.equal((await timed('pulse', id)).elapsedMs, 29_999);
    t.mock.timers.tick(1);
    const { event } = await timed('pulse', id);
    assert.deepEqual((await timed('pulse', id)).event.id, event.id);
    return event;
  }
  const secondPage = await read(2, visitId);
  assert.equal(secondPage.points, 0);
  assert.equal(secondPage.chapters, 0);
  const firstPage = await read(1, visitId);
  assert.equal(firstPage.points, 11);
  assert.equal(firstPage.chapters, 1);
  const reread = await read(1, randomUUID());
  assert.equal(reread.words, 320);
  assert.equal(reread.newWords, 0);
  assert.equal(reread.points, 0);
  assert.equal(await credited(), 11);
  assert.equal((await get(book)).lastPage, 3);

  const session = (await get('/history')).records.find((record) => record.id === visitId);
  assert.deepEqual([session.pages, session.words, session.seconds, session.points], [2, 600, 60, 11]);
  assert.equal((await get('/history/' + visitId + '?book=' + bookId + '&day=' + session.day)).pages.length, 2);

  const plain = '许梅在院子的槐树下捡到陶罐，里面是祖父留下的地图。' + '沿山路走到河边，她发现另一张地图藏在桥下。'.repeat(140);
  const { id: plainId } = await post('/import', {
    id: randomUUID(), filename: '地图.txt', base64: Buffer.from(plain).toString('base64'),
  }, 201);
  assert.equal((await get('/books/' + plainId)).chapterSource, 'none');
  assert.ok((await post('/books/' + plainId + '/split', {})).chapters.length >= 2);
  const answer = await post('/books/' + plainId + '/assistant', { mode: 'question', question: '在哪里捡到陶罐？' });
  assert.ok(answer.refs.some(({ page, text }) => page === 1 && text.includes('槐树')));
  assert.ok((await post('/books/' + plainId + '/assistant', { mode: 'outline' })).sections.length);
  assert.ok((await post('/books/' + plainId + '/assistant', { mode: 'plot' })).sections.length);

  const { id: paperId } = await post('/paper', {
    id: randomUUID(), title: '纸质故事书', totalPages: 19, wordsPerPage: 600,
    chapters: Array.from({ length: 19 }, (_, index) => ({ page: index + 1, title: '章节 ' + (index + 1) })),
  }, 201);
  const paper = '/books/' + paperId + '/paper-log';
  const manual = (page, extra = {}) => ({ id: randomUUID(), firstPage: page, lastPage: page, seconds: 30, confirmed: true, ...extra });
  await post(paper, manual(1, { confirmed: false }), 400);
  await post(paper, manual(1, { lastPage: 2, seconds: 59 }), 400);
  let total = 11;
  for (let index = 0; index < 14; index += 1) {
    if (index) t.mock.timers.setTime(start + 86_400_000 * index);
    if (index === 6 || index === 12) child = await login();
    const entry = manual(index + 1);
    const result = await post(paper, entry, 201);
    const bonus = Math.floor((index + 1) / 7);
    assert.deepEqual([result.words, result.chapters, result.points], [600, 1, 11 + bonus * 2]);
    if (!index) assert.equal((await post(paper, entry, 201)).id, result.id);
    total += result.points;
  }
  assert.equal((await get()).streak, 14);
  assert.equal(await credited(), total);
  t.mock.timers.setTime(start + 86_400_000 * 15);
  assert.equal((await get()).streak, 0);
  assert.equal((await post(paper, manual(15), 201)).points, 11);
  assert.equal((await get()).streak, 1);
  assert.equal(await credited(), total + 11);

  const { id: longPaperId } = await post('/paper', {
    id: randomUUID(), title: '纸质长篇', totalPages: 2400, wordsPerPage: 3000,
  }, 201);
  await post('/books/' + longPaperId + '/paper-log', manual(1, { lastPage: 2400, seconds: 72_000 }), 201);
  const { activities } = await (await app.call('/api/dashboard', { cookie: child })).json();
  assert.deepEqual(activities.filter(({ title }) => title === '阅读《纸质长篇》').map(({ points, note }) => [points, note]),
    [[12_000, '第 1–2400 页 · 7200000 字（纸质书估算）']]);
});

test('同一次电子书阅读的加分合成一条，跨天、跳页和未正常退出均保留有效进度', async (t) => {
  const database = await testDatabase();
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-01T23:59:00+08:00') });
  let app = await launch(database.name);
  t.after(async () => {
    await app?.close();
    await database.drop();
  });
  const admin = cookie(await app.call('/admin/api/setup', { body: adminAccount }));
  assert.equal((await app.call('/admin/api/family/users', { cookie: admin, body: { ...childAccount, role: 'child' } })).status, 201);
  const child = cookie(await app.call('/api/login', { body: childAccount }));
  const call = async (path, body, status = 200) => {
    const response = await app.call(path, { cookie: child, body });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
  const contents = [
    ['第一章 起点', 300], ['第二章 中途', 540], ['第三章 远方', 300], ['第四章 终点', 500],
  ].map(([title, words]) => `${title}\n${'甲'.repeat(words)}`).join('\n');
  const base = '/api/reading';
  const { id: bookId } = await call(base + '/import', {
    id: randomUUID(), filename: '旅程.txt', base64: Buffer.from(contents).toString('base64'),
  }, 201);
  const visitId = randomUUID();
  const timed = (action, id, extra = {}) => call(base + '/books/' + bookId + '/timer/' + action, { id, ...extra });
  const startPage = async (page, visit = visitId) => {
    const id = randomUUID();
    await timed('start', id, { page, visitId: visit });
    for (let pulse = 0; pulse < 5; pulse += 1) {
      t.mock.timers.tick(5_000);
      await timed('pulse', id);
    }
    t.mock.timers.tick(5_000);
    return id;
  };
  assert.equal((await timed('pulse', await startPage(1))).event.points, 10);
  const initial = (await call('/api/dashboard')).activities[0];
  assert.equal(initial.note, '第 1 页 · 第 1 章 · 300 字');

  const closing = await startPage(4);
  const { event: finished } = await timed('stop', closing, { save: true });
  assert.equal(finished.points, 11);
  const retries = await Promise.all([timed('pulse', closing), timed('stop', closing, { save: true })]);
  assert.deepEqual(retries.map(({ event }) => event.id), [finished.id, finished.id]);
  const joined = await call('/api/dashboard');
  assert.deepEqual(joined.activities.map(({ id, points, note }) => [id, points, note]),
    [[initial.id, 21, '第 1、4 页 · 第 1、3 章 · 600 字']]);
  assert.equal(joined.todayPoints, 11);

  assert.equal((await timed('pulse', await startPage(5))).event.points, 0);
  await timed('start', randomUUID(), { page: 6, visitId });
  await app.close();
  app = null;
  app = await launch(database.name);

  const recovered = await call('/api/dashboard');
  assert.equal(recovered.balance.earned, 21);
  assert.deepEqual(recovered.activities.map(({ id, points, note }) => [id, points, note]),
    [[initial.id, 21, '第 1、4–5 页 · 第 1、3–4 章 · 920 字']]);
  const { records } = await call(base + '/history');
  assert.deepEqual(records.map(({ id, day, pages, words, points }) => [id, day, pages, words, points]),
    [[visitId, '2026-03-02', 3, 920, 21]]);
  const { pages } = await call(`${base}/history/${visitId}?book=${bookId}`);
  assert.deepEqual(pages.map(({ page, words }) => [page, words]), [[1, 300], [4, 300], [5, 320]]);
  assert.deepEqual((await call(base)).daily.map(({ words, points }) => [words, points]), [[300, 10], [620, 11]]);

  assert.equal((await timed('pulse', await startPage(6, randomUUID()))).event.points, 10);
  assert.deepEqual((await call('/api/dashboard')).activities.map(({ points }) => points), [10, 21]);
});

test('书架在同一账号的不同会话间同步，删除和恢复保留书签、记录与积分', async (t) => {
  const database = await testDatabase();
  const app = await launch(database.name);
  t.after(async () => {
    await app.close();
    await database.drop();
  });
  const admin = cookie(await app.call('/admin/api/setup', { body: adminAccount }));
  const otherAccount = { ...childAccount, username: 'another-child', name: '另一位学生' };
  for (const account of [childAccount, otherAccount]) {
    assert.equal((await app.call('/admin/api/family/users', { cookie: admin, body: { ...account, role: 'child' } })).status, 201);
  }

  const signIn = async (account) => cookie(await app.call('/api/login', { body: account }));
  const [firstDevice, secondDevice, otherChild] = await Promise.all([signIn(childAccount), signIn(childAccount), signIn(otherAccount)]);
  const read = async (session, path = '', body, status = 200) => {
    const response = await app.call('/api/reading' + path, { cookie: session, body });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };

  const upload = { id: randomUUID(), filename: '旅程.txt', base64: Buffer.from('甲'.repeat(800)).toString('base64') };
  const { id: ebookId } = await read(firstDevice, '/import', upload, 201);
  const { id: paperId } = await read(firstDevice, '/paper', {
    id: randomUUID(), title: '纸质书', totalPages: 3, wordsPerPage: 600,
  }, 201);
  const ebook = '/books/' + ebookId;
  const paper = '/books/' + paperId;
  await read(firstDevice, ebook + '/position', { page: 2 });
  assert.equal((await read(secondDevice, ebook + '/position', { page: 1, opening: true })).page, 2);
  const record = await read(firstDevice, paper + '/paper-log', {
    id: randomUUID(), firstPage: 1, lastPage: 1, seconds: 30, confirmed: true,
  }, 201);
  const timer = { id: randomUUID(), visitId: randomUUID(), page: 2 };
  await read(firstDevice, ebook + '/timer/start', timer);
  assert.equal((await read(secondDevice)).books.length, 2);
  assert.equal((await read(otherChild)).books.length, 0);
  await read(otherChild, ebook + '/delete', {}, 404);

  await Promise.all([read(firstDevice, ebook + '/delete', {}), read(secondDevice, ebook + '/delete', {})]);
  await read(secondDevice, paper + '/delete', {});
  const deleted = await read(firstDevice);
  assert.deepEqual(deleted.books, []);
  assert.deepEqual(new Set(deleted.deletedBooks.map(({ id }) => id)), new Set([ebookId, paperId]));
  assert.equal(deleted.pointsTotal, record.points);
  assert.equal((await read(secondDevice, '/history')).records.find(({ id }) => id === record.id).points, record.points);
  await read(firstDevice, ebook + '/pages/2', undefined, 404);
  await read(firstDevice, ebook + '/timer/pulse', { id: timer.id }, 404);
  await read(firstDevice, '/import', { ...upload, id: randomUUID() }, 409);
  await read(otherChild, ebook + '/restore', {}, 404);

  await read(secondDevice, ebook + '/restore', {});
  await read(secondDevice, paper + '/restore', {});
  assert.deepEqual((await read(firstDevice)).deletedBooks, []);
  assert.equal((await read(firstDevice, ebook)).lastPage, 2);
  assert.equal((await read(firstDevice, paper)).readPages, 1);
  await read(firstDevice, ebook + '/timer/pulse', { id: timer.id }, 409);
  assert.deepEqual(await read(firstDevice, '/import', { ...upload, id: randomUUID() }, 201), { id: ebookId, existing: true });
});

async function launch(database, publicOrigin, lanAddress, appUpdatesDirectory) {
  const directory = await mkdtemp(join(tmpdir(), 'rewards-admin-entry-'));
  const adminEntryFile = join(directory, 'admin-entry.json');
  async function setEntryPassword(password) {
    if (password == null) return rm(adminEntryFile, { force: true });
    const salt = randomBytes(16);
    const hash = pbkdf2Sync(password, salt, 600_000, 32, 'sha256');
    await writeFile(adminEntryFile, JSON.stringify({ salt: salt.toString('hex'), hash: hash.toString('hex') }));
  }
  await setEntryPassword(entryPassword);
  const server = await createRewardsServer({ database, publicOrigin, lanAddress, appUpdatesDirectory, adminEntryFile });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const local = `http://127.0.0.1:${server.address().port}`;
  const target = new URL(publicOrigin ?? local);
  if (lanAddress) target.hostname = lanAddress;

  function call(path, { body, cookie, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const connection = request(`${local}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Host: target.host,
          ...(publicOrigin ? { 'X-Forwarded-Proto': 'https' } : {}),
          ...(body === undefined ? {} : { Origin: target.origin, 'Content-Type': 'application/json' }),
          ...(cookie ? { Cookie: cookie } : {}),
          ...headers,
        },
      }, (response) => resolve(new Response(Readable.toWeb(response), { status: response.statusCode, headers: response.headers })));
      connection.once('error', reject);
      connection.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  const unlocked = await call('/api/admin-entry', { body: { password: entryPassword } });
  assert.equal(unlocked.status, 200);
  const gate = cookie(unlocked);
  return {
    gate, setEntryPassword,
    call(path, { withEntry = true, cookie: auth, ...options } = {}) {
      const cookies = withEntry && path.startsWith('/admin/') ? [auth, gate].filter(Boolean).join('; ') : auth;
      return call(path, { ...options, cookie: cookies });
    },
    async close() {
      const closed = once(server, 'close');
      server.close();
      await closed;
      await rm(adminEntryFile, { force: true });
      await rmdir(directory);
    },
  };
}

function cookie(response) {
  return response.headers.getSetCookie()[0].split(';')[0];
}

test('管理页和接口须先验证入口密码，更换密码和退出后会收回此前的入口权限', async (t) => {
  const database = await testDatabase();
  const app = await launch(database.name);
  t.after(async () => {
    await app.close();
    await database.drop();
  });
  const unlock = (password, extra = {}) => app.call('/api/admin-entry', { body: { password }, ...extra });
  const locked = { withEntry: false };
  assert.match((await (await app.call('/api/about')).json()).version, /^\d+\.\d+\.\d+$/u);
  const direct = await app.call('/admin/', locked);
  assert.equal(direct.status, 303);
  assert.equal(direct.headers.get('location'), '/');
  assert.equal((await app.call('/admin/api/setup', { ...locked, body: adminAccount })).status, 403);
  assert.equal((await app.call('/admin/api/login', { ...locked, body: adminAccount })).status, 403);
  assert.equal((await unlock(adminAccount.password)).status, 401);
  assert.equal((await unlock(entryPassword, { headers: { Origin: 'https://other.example' } })).status, 403);
  assert.equal((await app.call('/api/session')).status, 200);

  const admin = cookie(await app.call('/admin/api/setup', { body: adminAccount }));
  assert.equal((await app.call('/admin/api/family', { cookie: admin })).status, 200);
  assert.equal((await app.call('/admin/api/family', { cookie: admin, ...locked })).status, 403);
  const reentry = await unlock(entryPassword, { cookie: `${app.gate}; ${admin}` });
  assert.equal(reentry.status, 200);
  assert.deepEqual(await reentry.json(), { ok: true });
  assert.equal((await app.call('/admin/api/session', { cookie: admin })).status, 403);
  const permit = cookie(reentry);
  const newEntry = { ...locked, cookie: permit };
  assert.equal((await (await app.call('/admin/api/session', newEntry)).json()).user, null);
  assert.equal((await app.call('/admin/api/family', { ...locked, cookie: `${permit}; ${admin}` })).status, 401);

  await app.setEntryPassword('新的管理入口口令-local');
  assert.equal((await app.call('/admin/api/session', newEntry)).status, 403);
  assert.equal((await unlock(entryPassword)).status, 401);
  const changed = await unlock('新的管理入口口令-local');
  assert.equal(changed.status, 200);
  const currentPermit = cookie(changed);
  const signedIn = await app.call('/admin/api/login', { ...locked, cookie: currentPermit, body: adminAccount });
  assert.equal(signedIn.status, 200);
  const identity = { ...locked, cookie: `${cookie(signedIn)}; ${currentPermit}` };
  assert.equal((await app.call('/admin/api/family', identity)).status, 200);
  assert.equal((await app.call('/admin/api/logout', { ...identity, body: {} })).status, 200);
  assert.equal((await app.call('/admin/api/session', identity)).status, 403);
  await app.setEntryPassword(null);
  assert.equal((await unlock(entryPassword)).status, 503);
  assert.equal((await app.call('/api/session')).status, 200);
});

test('App 只收到已推送版本的通知并可下载对应 APK', async (t) => {
  const database = await testDatabase();
  const directory = await mkdtemp(join(tmpdir(), 'rewards-app-updates-'));
  let app;
  t.after(async () => {
    await app?.close();
    await database.drop();
    await rm(directory, { recursive: true, force: true });
  });
  const apk = Buffer.from('test APK bytes');
  const release = { versionCode: 2, versionName: '1.1.0', size: apk.length, sha256: createHash('sha256').update(apk).digest('hex') };
  const archive = join(directory, 'releases', '2');
  const notice = join(directory, 'notice.json');
  await mkdir(archive, { recursive: true });
  await writeFile(join(archive, 'rewards.apk'), apk);
  await writeFile(join(archive, 'release.json'), JSON.stringify(release));
  app = await launch(database.name, undefined, undefined, directory);

  const check = () => app.call('/api/app-update');
  const download = (code) => app.call(`/api/app-update/${code}/apk`);
  assert.deepEqual(await (await check()).json(), { release: null });
  assert.equal((await download(2)).status, 404);
  assert.equal((await app.call('/api/app-update', { body: { versionCode: 2 } })).status, 405);

  const notes = '新版支持检查更新。';
  await writeFile(notice, JSON.stringify({ versionCode: 2, notes }));
  const response = await check();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { release: { ...release, notes } });
  const file = await download(2);
  assert.equal(file.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), apk);
  assert.equal((await download(1)).status, 404);

  await rm(join(archive, 'rewards.apk'));
  assert.equal((await check()).status, 503);
  assert.deepEqual(await (await app.call('/api/session')).json(), { user: null, needsSetup: true });

  await rm(notice);
  assert.deepEqual(await (await check()).json(), { release: null });
  assert.equal((await download(2)).status, 404);
});

async function testDatabase() {
  const name = `FamilyRewardsTest_${randomBytes(7).toString('hex')}`;
  assert.equal(await createDatabase(name), true);
  return {
    name,
    async drop() {
      const master = await connect('master');
      try {
        await master.request().batch(`
          ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
          DROP DATABASE [${name}];
        `);
      } finally {
        await master.close();
      }
    },
  };
}

test('独立管理账号、并发兑换、三张截图及数据持久化', async (t) => {
  const database = await testDatabase();
  let app;
  t.after(async () => {
    if (app) await app.close();
    await database.drop();
  });
  const external = 'https://rewards.example.test';
  await assert.rejects(createRewardsServer({ database: database.name, publicOrigin: external }), /本机模式/);
  app = await launch(database.name);

  let admin, child, parent, cookies;
  await t.test('三个角色在同一个浏览器里独立登录', async () => {
    assert.equal((await (await app.call('/api/session')).json()).needsSetup, true);
    assert.equal((await app.call('/admin/api/setup', { body: adminAccount, headers: { Origin: 'https://other.example' } })).status, 403);
    const created = await app.call('/admin/api/setup', { body: adminAccount });
    assert.equal(created.status, 201);
    admin = cookie(created);
    assert.equal((await created.json()).user.role, 'admin');

    const invite = async (role) => (await (await app.call('/admin/api/family/invite', { cookie: admin, body: { role } })).json()).token;
    const childInvite = await invite('child');
    const parentInvite = await invite('parent');
    assert.equal((await app.call('/api/join', { body: { ...childAccount, invite: parentInvite } })).status, 410);
    const childJoin = await app.call('/api/join', { cookie: admin, body: { ...childAccount, invite: childInvite } });
    assert.equal(childJoin.status, 201);
    child = cookie(childJoin);
    const parentJoin = await app.call('/parent/api/join', { cookie: `${admin}; ${child}`, body: { ...parentAccount, invite: parentInvite } });
    assert.equal(parentJoin.status, 201);
    parent = cookie(parentJoin);
    cookies = `${admin}; ${child}; ${parent}`;
    for (const [prefix, role] of [['', 'child'], ['/parent', 'parent'], ['/admin', 'admin']]) {
      const { user } = await (await app.call(`${prefix}/api/session`, { cookie: cookies })).json();
      assert.equal(user.role, role);
      assert.equal(user.canCreateAdmin, false);
    }

    assert.equal((await app.call('/parent/api/join', { body: { ...parentAccount, invite: parentInvite } })).status, 410);
    assert.equal((await app.call('/api/family/invite', { cookie: cookies, body: { role: 'parent' } })).status, 403);
    assert.equal((await app.call('/parent/api/family/rate', { cookie: cookies, body: { rateCents: 5 } })).status, 403);
    assert.equal((await app.call('/admin/api/dashboard', { cookie: cookies })).status, 403);
  });

  const activity = { id: randomUUID(), title: '阅读半小时', category: 'study', points: 100, day: today(), note: '' };
  const dashboard = async (prefix = '', account = cookies) => (await app.call(`${prefix}/api/dashboard`, { cookie: account })).json();

  await t.test('记录只入账一次并阻止积分超额占用', async () => {
    assert.equal((await app.call('/api/activities', { body: activity, cookie: parent })).status, 401);
    assert.equal((await app.call('/parent/api/activities', { body: activity, cookie: cookies })).status, 403);
    assert.equal((await app.call('/admin/api/activities', { body: activity, cookie: cookies })).status, 403);
    assert.equal((await app.call('/api/activities', { body: activity, cookie: cookies, headers: { 'X-Rewards-User': randomUUID() } })).status, 409);
    assert.equal((await app.call('/api/activities', { body: activity, cookie: cookies })).status, 201);
    assert.equal((await app.call('/api/activities', { body: activity, cookie: cookies })).status, 201);
    assert.deepEqual((await dashboard()).balance, { earned: 100, held: 0, spent: 0, available: 100 });

    const submit = (id) => app.call('/api/redemptions', { cookie: child, body: { id, points: 70, rateCents: 10, screenshot: image } });
    const result = await Promise.all([submit(randomUUID()), submit(randomUUID())]);
    assert.deepEqual(result.map((response) => response.status).sort(), [201, 409]);
    const { id } = await result.find((response) => response.status === 201).json();
    assert.deepEqual((await dashboard()).balance, { earned: 100, held: 70, spent: 0, available: 30 });
    assert.equal((await app.call(`/api/redemptions/${id}/approve`, { cookie: child, body: {} })).status, 403);
    assert.equal((await app.call(`/admin/api/redemptions/${id}/approve`, { cookie: cookies, body: {} })).status, 403);
    assert.equal((await app.call(`/parent/api/redemptions/${id}/transfer`, { cookie: cookies, body: { screenshot: image } })).status, 409);
    assert.equal((await app.call(`/parent/api/redemptions/${id}/reject`, { cookie: cookies, body: { note: '暂缓兑换' } })).status, 200);
    assert.deepEqual((await dashboard()).balance, { earned: 100, held: 0, spent: 0, available: 100 });
  });

  const exchange = { id: randomUUID(), points: 40, rateCents: 10, note: '家庭兑换' };
  const act = (action, prefix, body = {}) => app.call(`${prefix}/api/redemptions/${exchange.id}/${action}`, { cookie: cookies, body });

  await t.test('审批、手动转账和领取按顺序留存截图及备注', async () => {
    assert.equal((await app.call('/api/redemptions', { cookie: child, body: exchange })).status, 400);
    assert.equal((await app.call('/api/redemptions', { cookie: child, body: { ...exchange, screenshot: image } })).status, 201);
    assert.equal((await app.call('/admin/api/family/rate', { cookie: cookies, body: { rateCents: 25 } })).status, 200);
    assert.equal((await act('receive', '', { screenshot: image })).status, 409);
    assert.equal((await act('approve', '/parent', { note: '同意兑换' })).status, 200);
    assert.equal((await act('transfer', '/parent')).status, 400);
    assert.equal((await act('transfer', '/parent', { note: '已手动转账', screenshot: image })).status, 200);
    assert.equal((await act('receive', '/parent', { screenshot: image })).status, 403);
    assert.equal((await act('receive', '')).status, 400);
    assert.equal((await act('receive', '', { screenshot: image })).status, 200);
    assert.equal((await act('receive', '', { screenshot: image })).status, 200);

    const view = await dashboard('/parent');
    assert.deepEqual(view.balance, { earned: 100, held: 0, spent: 40, available: 60 });
    const item = view.redemptions.find(({ id }) => id === exchange.id);
    assert.equal(item.amountCents, 400);
    assert.equal(item.rateCents, 10);
    assert.deepEqual(item.events.map(({ status }) => status), ['pending', 'approved', 'transferred', 'received']);
    assert.equal(item.events[1].note, '同意兑换');
    const screenshots = item.events.filter(({ evidenceId }) => evidenceId);
    assert.equal(screenshots.length, 3);
    for (const event of screenshots) {
      const path = `/parent/api/evidence/${event.evidenceId}`;
      assert.equal((await app.call(path)).status, 401);
      const allowed = await app.call(path, { cookie: cookies });
      assert.equal(allowed.headers.get('content-type'), 'image/png');
      assert.equal(Buffer.from(await allowed.arrayBuffer()).toString('base64'), image);
    }
  });

  await t.test('管理员管理账号，记账保存分钟、自定义类别和 10 MB 附件', async () => {
    const credentials = { name: '新子女', username: 'child_b', password: 'second-child-test-password' };
    const create = (account = cookies) => app.call('/admin/api/family/users', { cookie: account, body: { ...credentials, role: 'child' } });
    assert.equal((await create(child)).status, 401);
    const added = await create();
    assert.equal(added.status, 201);
    const { user: newUser } = await added.json();
    assert.equal((await create()).status, 409);
    const edit = (action, body = {}) => app.call(`/admin/api/family/users/${newUser.id}/${action}`, { cookie: cookies, body });
    assert.equal((await edit('name', { name: '新的昵称' })).status, 200);

    const signed = await app.call('/api/login', { body: credentials });
    assert.equal(signed.status, 200);
    assert.equal((await signed.json()).user.name, '新的昵称');
    const newCookie = cookie(signed);
    const file = Buffer.alloc(10 * 1024 * 1024, 73);
    const task = { id: randomUUID(), title: '自定义活动', category: 'other', otherLabel: '家庭劳动', points: 9, day: today(), completionTime: '13:45' };
    const submit = (body) => app.call('/api/activities', { cookie: newCookie, body });
    assert.equal((await submit({ ...task, completionTime: '25:01' })).status, 400);
    assert.equal((await submit({
      ...task, file: { filename: '大文件.bin', base64: Buffer.concat([file, Buffer.from('1')]).toString('base64') },
    })).status, 413);
    assert.equal((await submit({
      ...task, file: { filename: '劳动记录.bin', base64: file.toString('base64') },
    })).status, 201);
    assert.equal((await submit({ ...task, id: randomUUID(), otherLabel: '' })).status, 201);

    const { activities } = await dashboard('', newCookie);
    const saved = activities.find(({ id }) => id === task.id);
    assert.equal(saved.completionTime, '13:45');
    assert.equal(saved.otherLabel, '家庭劳动');
    assert.equal(saved.filename, '劳动记录.bin');
    assert.equal(activities.find(({ id }) => id !== task.id).otherLabel, '');
    assert.equal((await dashboard()).balance.available, 60);
    const path = `/api/activities/${task.id}/file`;
    assert.equal((await app.call(path, { cookie: child })).status, 404);
    const downloaded = await app.call('/parent' + path, { cookie: parent });
    assert.equal(downloaded.status, 200);
    assert.match(downloaded.headers.get('content-disposition'), /^attachment;.*filename\*=UTF-8''/);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), file);

    assert.equal((await edit('delete')).status, 200);
    assert.equal((await (await app.call('/api/session', { cookie: newCookie })).json()).user, null);
    assert.equal((await app.call('/api/login', { body: credentials })).status, 401);
    const archived = await (await app.call(`/parent/api/dashboard?child=${newUser.id}`, { cookie: parent })).json();
    assert.equal(archived.child.archived, true);
    assert.equal(archived.activities.find(({ id }) => id === task.id).otherLabel, '家庭劳动');
  });

  await t.test('查词、递增的新学积分与批量复习共用账本', async () => {
    const post = (path, body, identity = cookies) => app.call(path, { cookie: identity, body });
    const vocab = async () => (await (await app.call('/api/vocabulary', { cookie: child })).json());
    const save = async (body) => {
      const response = await post('/api/vocabulary/cards', body);
      assert.equal(response.status, 201);
      return response.json();
    };
    const review = async (body) => {
      const response = await post('/api/vocabulary/reviews', body);
      assert.equal(response.status, 201);
      return response.json();
    };
    const original = await dashboard();
    const dictionary = await (await app.call('/api/vocabulary/lookup?source=de&term=Danke&targets=en,zh', { cookie: child })).json();
    assert.equal(dictionary.exact, true);
    assert.equal(dictionary.matches[0].translations.en[0], 'Thank you');
    assert.equal(dictionary.matches[0].translations.zh[0], '谢谢');
    const initialVocabulary = await vocab();
    assert.deepEqual(initialVocabulary.rules, { newLanguagePoints: 1, reviewPoints: 1 });
    assert.equal(Object.keys(initialVocabulary.languages).at(-1), 'zh');
    assert.deepEqual((await dashboard()).balance, original.balance);
    assert.equal((await app.call('/parent/api/vocabulary', { cookie: parent })).status, 403);

    const request = {
      id: randomUUID(), primaryLanguage: 'de',
      terms: [
        { language: 'de', term: 'Danke', learn: true },
        { language: 'en', term: 'Thank you', learn: true },
        { language: 'zh', term: '谢谢', learn: true },
      ],
    };
    const first = await save(request);
    assert.deepEqual(first, { cardId: request.id, count: 2, points: 3 });
    assert.deepEqual(await save(request), first);
    assert.equal((await post('/api/vocabulary/cards', {
      ...request, id: randomUUID(), terms: request.terms.map((term) => ({ ...term, term: term.term.toUpperCase() })),
    })).status, 409);
    const afterTwo = await dashboard();
    assert.equal(afterTwo.balance.available, original.balance.available + 3);
    assert.equal(afterTwo.activities.find(({ id }) => id === request.id).note, '德语 Danke +1 分，英语 Thank you +2 分');

    assert.equal((await save({
      ...request, id: randomUUID(), cardId: first.cardId,
      terms: request.terms.map((term) => term.language === 'de' ? { ...term, term: 'Danke!' } : term),
    })).points, 0);
    const extra = { language: 'ru', term: 'Спасибо', learn: true };
    assert.equal((await save({ ...request, id: randomUUID(), cardId: first.cardId, terms: [...request.terms, extra] })).points, 3);
    const overlap = await save({
      id: randomUUID(), primaryLanguage: 'ru',
      terms: [extra, { language: 'zh', term: '多谢', learn: false }],
    });
    assert.equal(overlap.points, 0);
    const expanded = (await vocab()).cards.find(({ id }) => id === first.cardId);
    assert.equal(expanded.terms.length, 4);
    assert.equal(expanded.learnedCount, 3);

    const reviewRequest = { id: randomUUID(), cardIds: [first.cardId, overlap.cardId, first.cardId], pointsPerWord: 3 };
    const done = await review(reviewRequest);
    assert.deepEqual(done, { cardId: null, count: 2, points: 6 });
    assert.deepEqual(await review(reviewRequest), done);
    assert.equal((await review({ ...reviewRequest, id: randomUUID() })).points, 0);
    assert.equal((await vocab()).cards.find(({ id }) => id === first.cardId).lastReviewDay, today());

    const ruleValues = { newLanguagePoints: 2, reviewPoints: 4 };
    assert.equal((await post('/api/family/vocabulary-rules', ruleValues)).status, 403);
    assert.equal((await post('/admin/api/family/vocabulary-rules', ruleValues)).status, 200);
    assert.deepEqual((await vocab()).rules, ruleValues);
    const apple = await save({
      id: randomUUID(), primaryLanguage: 'de',
      terms: [{ language: 'de', term: 'Apfel', learn: true }, { language: 'en', term: 'Apple', learn: true }],
    });
    assert.equal(apple.points, 5);
    const [one, two] = await Promise.all([review({ id: randomUUID(), cardIds: [apple.cardId] }),
      review({ id: randomUUID(), cardIds: [apple.cardId] })]);
    assert.deepEqual([one.points, two.points].sort(), [0, 4]);
    const updated = await dashboard();
    assert.equal(updated.balance.available, original.balance.available + 21);
    assert.equal(updated.activities.filter(({ title }) => title.startsWith('外语')).length, 5);
  });

  await t.test('管理员调整积分和记录，修改兑换后按新金额审批', async () => {
    const readRecords = async () => {
      const response = await app.call('/admin/api/records', { cookie: admin });
      assert.equal(response.status, 200);
      return response.json();
    };
    const initial = await readRecords();
    const { id: childId } = initial.child;
    const edit = (kind, values, account = admin, prefix = '/admin') => app.call(`${prefix}/api/records/${kind}`, {
      cookie: account, body: { id: randomUUID(), childId, ...values },
    });
    assert.equal(initial.children.length, 1);
    assert.equal((await app.call('/parent/api/records', { cookie: parent })).status, 403);
    assert.equal((await edit('points', { delta: 10 }, child, '')).status, 403);
    assert.equal((await edit('points', { delta: 10 }, parent, '/parent')).status, 403);

    const increase = { id: randomUUID(), delta: 10, reason: '补记奖励' };
    assert.equal((await edit('points', increase)).status, 200);
    assert.equal((await edit('points', increase)).status, 200);
    assert.equal((await edit('points', { delta: -3 })).status, 200);
    assert.equal((await dashboard()).balance.available, initial.balance.available + 7);

    const task = { targetId: activity.id, title: '阅读记录已核对', category: 'other', otherLabel: '阅读实践',
      day: today(), completionTime: '15:30', points: 90, expectedPoints: 100, note: '核对时长' };
    assert.equal((await edit('tasks', task)).status, 200);
    assert.equal((await edit('tasks', task)).status, 409);
    const updated = await dashboard();
    assert.equal(updated.activities.length, initial.activities.length);
    const saved = updated.activities.find(({ id }) => id === activity.id);
    assert.deepEqual([saved.title, saved.otherLabel, saved.completionTime, saved.points], ['阅读记录已核对', '阅读实践', '15:30', 90]);
    assert.equal(updated.balance.earned, initial.balance.earned - 10);
    assert.equal(updated.balance.available, initial.balance.available - 3);
    assert.equal(updated.changes.filter(({ kind }) => kind === 'points').length, 2);
    assert.equal((await edit('points', { delta: -(updated.balance.available + 1) })).status, 409);

    const card = initial.vocabulary.cards.find(({ primaryLanguage, terms }) => primaryLanguage === 'de' && terms.some(({ term }) => term === 'Danke'));
    const amendedTerms = card.terms.map(({ language, term }) => ({
      language, term: language === 'zh' ? '谢谢你' : term, learn: true,
    }));
    amendedTerms.push({ language: 'fr', term: 'Merci', learn: true });
    const word = { targetId: card.id, primaryLanguage: card.primaryLanguage, updatedAt: card.updatedAt, terms: amendedTerms };
    assert.equal((await edit('vocabulary', word)).status, 200);
    assert.equal((await edit('vocabulary', word)).status, 409);
    const corrected = (await readRecords()).vocabulary.cards.find(({ id }) => id === card.id);
    assert.equal(corrected.terms.find(({ language }) => language === 'zh').term, '谢谢你');
    assert.equal(corrected.terms.find(({ language }) => language === 'fr').learned, false);
    assert.equal(corrected.learnedCount, card.learnedCount);
    assert.equal((await dashboard()).balance.available, updated.balance.available);

    const id = randomUUID();
    const { rateCents } = updated;
    assert.equal((await app.call('/api/redemptions', { cookie: child, body: { id, points: 20, rateCents, screenshot: image } })).status, 201);
    const actOnEdit = (operation, prefix, body = {}) => app.call(`${prefix}/api/redemptions/${id}/${operation}`, { cookie: cookies, body });
    assert.equal((await actOnEdit('approve', '/parent', { note: '第一次确认' })).status, 200);
    const audit = { id: randomUUID(), targetId: id, points: 25, revision: 1, reason: '修正申请积分' };
    assert.equal((await edit('redemptions', audit)).status, 200);
    assert.equal((await edit('redemptions', audit)).status, 200);
    const revised = await dashboard('/parent');
    assert.equal(revised.balance.held, 25);
    assert.equal(revised.balance.available, updated.balance.available - 25);
    const request = revised.redemptions.find((item) => item.id === id);
    assert.deepEqual([request.points, request.amountCents, request.revision, request.status], [25, 25 * rateCents, 2, 'pending']);
    assert.equal(request.events[1].note, '第一次确认');
    assert.equal((await app.call(`/admin/api/evidence/${request.events[0].evidenceId}`, { cookie: admin })).status, 200);
    assert.deepEqual(request.amendments.map(({ before, after }) => [before.points, after.points]), [[20, 25]]);
    assert.equal((await actOnEdit('approve', '/parent')).status, 409);
    assert.equal((await actOnEdit('approve', '/admin', { revision: 2 })).status, 403);
    assert.equal((await actOnEdit('approve', '/parent', { revision: 2 })).status, 200);
    assert.equal((await actOnEdit('transfer', '/parent', { revision: 1, screenshot: image })).status, 409);
    assert.equal((await actOnEdit('transfer', '/parent', { revision: 2, screenshot: image })).status, 200);
    assert.equal((await edit('redemptions', { targetId: id, points: 28, revision: 2 })).status, 409);
    assert.equal((await actOnEdit('receive', '', { revision: 2, screenshot: image })).status, 200);
    const received = (await dashboard()).redemptions.find((item) => item.id === id);
    assert.equal(received.status, 'received');
    assert.deepEqual(received.events.filter(({ status }) => status === 'approved').map(({ revision }) => revision), [1, 2]);
    const changes = (await readRecords()).changes;
    assert.equal(changes.length, 5);
    assert.ok(changes.every(({ actor, createdAt }) => actor === adminAccount.name && Number.isFinite(Date.parse(createdAt))));
  });

  await t.test('重启后保留数据，公网模式只接受配置的 HTTPS 入口', async () => {
    await app.close();
    app = null;
    app = await launch(database.name, external);
    assert.equal((await app.call('/healthz')).status, 200);
    assert.equal((await app.call('/healthz', { headers: { 'X-Forwarded-Proto': 'http' } })).status, 421);
    assert.equal((await app.call('/healthz', { headers: { Host: 'other.example.test' } })).status, 421);
    const loggedIn = await app.call('/api/login', { body: childAccount });
    assert.equal(loggedIn.status, 200);
    assert.match(loggedIn.headers.get('set-cookie'), /^__Host-rewards_session_child=.*HttpOnly.*SameSite=Strict.*Secure/);
    assert.equal((await dashboard('', cookie(loggedIn))).redemptions.find(({ id }) => id === exchange.id).status, 'received');
    assert.equal((await dashboard('', cookie(loggedIn))).activities.find(({ id }) => id === activity.id).points, 90);
  });
});

test('局域网试用只接受配置的地址和同源提交，并在本机完成首次初始化', async (t) => {
  const database = await testDatabase();
  const lanAddress = '192.168.0.13';
  let app;
  t.after(async () => {
    if (app) await app.close();
    await database.drop();
  });

  await assert.rejects(createRewardsServer({ database: database.name, lanAddress }), /在本机模式创建管理员账号/);
  await assert.rejects(createRewardsServer({ lanAddress: '0.0.0.0' }), /私有 IPv4 地址/);
  await assert.rejects(createRewardsServer({ lanAddress, publicOrigin: 'https://rewards.example.test' }), /只能设置其中一项/);

  app = await launch(database.name);
  assert.equal((await app.call('/admin/api/setup', { body: adminAccount })).status, 201);
  await app.close();
  app = null;
  app = await launch(database.name, undefined, lanAddress);
  assert.equal((await app.call('/healthz')).status, 200);
  assert.equal((await app.call('/healthz', { headers: { Host: 'other.example.test' } })).status, 421);
  assert.equal((await app.call('/admin/api/setup', { body: adminAccount })).status, 409);
  assert.equal((await app.call('/admin/api/login', { body: adminAccount, headers: { Origin: 'http://other.example.test' } })).status, 403);

  const login = await app.call('/admin/api/login', { body: adminAccount });
  assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie'), /^rewards_session_admin=.*HttpOnly.*SameSite=Strict/);
  assert.doesNotMatch(login.headers.get('set-cookie'), /; Secure/);
  const session = await (await app.call('/admin/api/session', { cookie: cookie(login) })).json();
  assert.equal(session.user.role, 'admin');
  assert.equal(session.needsSetup, false);
});

test('迁移 SQLite 中的账号、会话、积分和兑换比例', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'family-rewards-legacy-'));
  const database = await testDatabase();
  let app;
  t.after(async () => {
    if (app) await app.close();
    await database.drop();
    for (const name of await readdir(folder)) await rm(join(folder, name));
    await rmdir(folder);
  });
  const filename = join(folder, 'legacy.sqlite');
  const db = new DatabaseSync(filename);
  db.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('child', 'parent')),
      admin INTEGER NOT NULL CHECK (admin IN (0, 1)), password_hash TEXT NOT NULL
    ) STRICT;
    CREATE UNIQUE INDEX single_child ON users(role) WHERE role = 'child';
    CREATE TABLE invitations (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, closed INTEGER NOT NULL DEFAULT 0) STRICT;
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL) STRICT;
    CREATE TABLE settings (id INTEGER PRIMARY KEY, rate_cents INTEGER NOT NULL) STRICT;
    INSERT INTO settings VALUES (1, 100);
    CREATE TABLE activities (
      id TEXT PRIMARY KEY, child_id TEXT NOT NULL REFERENCES users(id), category TEXT NOT NULL,
      title TEXT NOT NULL, points INTEGER NOT NULL, day TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE redemptions (id TEXT PRIMARY KEY);
    CREATE TABLE evidence (id TEXT PRIMARY KEY);
    CREATE TABLE redemption_events (redemption_id TEXT NOT NULL);
  `);
  const childId = randomUUID();
  const parentId = randomUUID();
  const legacyTokens = [randomBytes(32).toString('base64url'), randomBytes(32).toString('base64url')];
  db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)').run(childId, 'legacy_child', '子女', 'child', 1, 'unused');
  db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)').run(parentId, 'legacy_parent', '家长', 'parent', 0, 'unused');
  for (const [index, userId] of [childId, parentId].entries()) {
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(createHash('sha256').update(legacyTokens[index]).digest('hex'), userId, Date.now() + 60_000);
  }
  db.prepare('INSERT INTO activities VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(randomUUID(), childId, 'study', '原积分记录', 11, today(), '', new Date().toISOString());
  db.close();

  assert.deepEqual(await migrateFromSqlite(filename, database.name),
    { users: 2, sessions: 2, invitations: 0, activities: 1, redemptions: 0, evidence: 0, redemption_events: 0 });
  await assert.rejects(migrateFromSqlite(filename, database.name), /已有积分系统数据/);
  app = await launch(database.name);
  const [child, parent] = legacyTokens.map((token) => `rewards_session=${token}`);
  const userInfo = async (path, identity) => (await (await app.call(path, { cookie: identity })).json()).user;
  assert.equal((await userInfo('/api/session', child)).canCreateAdmin, true);
  assert.equal(await userInfo('/api/session', parent), null);
  assert.equal((await userInfo('/parent/api/session', parent)).id, parentId);
  assert.equal((await app.call('/parent/api/family/create-admin', { cookie: parent, body: adminAccount })).status, 403);

  assert.equal((await app.call('/api/family/create-admin', { cookie: child, body: adminAccount })).status, 403);
  assert.equal((await (await app.call('/admin/api/session', { cookie: child })).json()).needsAdminUpgrade, true);
  const newAdmin = await app.call('/admin/api/family/create-admin', { cookie: child, body: adminAccount });
  assert.equal(newAdmin.status, 201);
  const jar = `${child}; ${cookie(newAdmin)}`;
  const upgraded = await userInfo('/api/session', jar);
  assert.equal(upgraded.id, childId);
  assert.equal(upgraded.canCreateAdmin, false);
  assert.equal((await userInfo('/admin/api/session', jar)).role, 'admin');
  assert.equal((await app.call('/api/family/create-admin', { cookie: jar, body: adminAccount })).status, 403);
  const dashboard = await (await app.call('/api/dashboard', { cookie: jar })).json();
  assert.equal(dashboard.balance.available, 11);
  assert.equal(dashboard.rateCents, 100);
  assert.equal(dashboard.activities[0].title, '原积分记录');
  assert.equal(dashboard.activities[0].completionTime, null);
});
