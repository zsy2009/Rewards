import assert from 'node:assert/strict';
import { mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { importCatalogBook, searchBooks } from '../src/reading-catalog.mjs';

async function libraryFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'rewards-reading-library-'));
  const previous = process.env.REWARDS_READING_LIBRARY;
  process.env.REWARDS_READING_LIBRARY = directory;
  t.after(async () => {
    if (previous === undefined) delete process.env.REWARDS_READING_LIBRARY;
    else process.env.REWARDS_READING_LIBRARY = previous;
    for (const file of await readdir(directory)) await unlink(join(directory, file));
    await rmdir(directory);
  });
  return directory;
}

const work = '測試章回小說';
const simplified = '测试章回小说';
const subtitle = ['第一回 入城', '第二回 相遇'];
const article = (title, text, displaytitle = title) => Response.json({ parse: {
  title, displaytitle, text: `<div class="mw-parser-output">${text}</div>`,
} });
const label = (index) => `${work}/第00${index + 1}回`;
const link = (index) => `<a href="/wiki/${encodeURIComponent(label(index))}">${subtitle[index]}</a>`;
const indexMarkup = `<p>版本导语</p><ul><li>${link(0)}</li><li>${link(1)}</li></ul>`;
const body = (index) => index === 0 ? '城门打开，旅人沿石阶走进城里。'.repeat(12) : '两人在旧桥边遇见，随后一起走向河岸。'.repeat(12);

test('维基文库目录按原顺序取齐正文，遵守限流并在断网时从本机书库重用', async (t) => {
  await libraryFixture(t);
  let offline = false;
  let firstChapterAttempts = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (offline) throw new TypeError('network offline');
    assert.equal(url.origin, 'https://zh.wikisource.org');
    if (url.searchParams.has('pageid')) return article(work, indexMarkup, `<span>${simplified}</span>`);
    const title = url.searchParams.get('page');
    const index = [label(0), label(1)].indexOf(title);
    assert.notEqual(index, -1);
    if (index === 0 && ++firstChapterAttempts === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '2' } });
    return article(title, `<div class="ws-header">${link(1 - index)}</div><p>${body(index)}</p>`);
  });
  const book = await importCatalogBook('wikisource', 5101);
  assert.equal(book.title, simplified);
  assert.equal(firstChapterAttempts, 2);
  assert.deepEqual(book.chapters.map(({ title }) => title), subtitle);
  assert.ok(book.pages[0].text.startsWith('城门打开'));
  assert.ok(book.pages[book.chapters[1].firstPage - 1].text.startsWith('两人在旧桥边遇见'));
  assert.equal(book.pages.some(({ text }) => text.includes('版本导语')), false);

  offline = true;
  for (const query of ['', simplified, work]) {
    const result = await searchBooks(query, 'local', 1);
    assert.deepEqual(result.results.map(({ provider, id }) => [provider, id]), [['local', 'wikisource-5101']]);
  }
  assert.deepEqual(await importCatalogBook('local', 'wikisource-5101'), book);
  assert.deepEqual(await importCatalogBook('wikisource', 5101), book);
  const mixed = await searchBooks(simplified, 'all', 1);
  assert.equal(mixed.results[0].provider, 'local');
  assert.deepEqual(mixed.unavailable, ['gutenberg', 'wikisource']);
  await assert.rejects(importCatalogBook('local', '../reading'), { status: 400 });
});

test('缺失正文或找不到章节的目录不会保存成书', async (t) => {
  const directory = await libraryFixture(t);
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.searchParams.get('pageid') === '5103') {
      return article(`${work}/目錄`, '<p>请打开原页查看章节链接。</p>');
    }
    if (url.searchParams.has('pageid')) return article(work, indexMarkup);
    if (url.searchParams.get('page') === label(0)) return article(label(0), `<p>${body(0)}</p>`);
    return Response.json({ error: { code: 'missingtitle' } });
  });
  await assert.rejects(importCatalogBook('wikisource', 5102), { status: 422 });
  await assert.rejects(importCatalogBook('wikisource', 5103), { status: 422 });
  assert.deepEqual(await readdir(directory), []);
});

test('古腾堡主站不可用时可以从镜像取得正文并留在本机', async (t) => {
  await libraryFixture(t);
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.origin === 'https://gutendex.com') return Response.json({
      id: 11, copyright: false, title: '测试用公版书', authors: [{ name: '作者' }],
    });
    if (url.hostname === 'www.mirrorservice.org') return new Response(body(0));
    return new Response(null, { status: 503 });
  });
  const book = await importCatalogBook('gutenberg', 11);
  assert.equal(book.title, '测试用公版书');
  assert.equal(book.pages[0].text, body(0));
  assert.deepEqual(await importCatalogBook('local', 'gutenberg-11'), book);
});
