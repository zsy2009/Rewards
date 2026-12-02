import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { RequestError } from './domain.mjs';
import { cleanText, fromHtml, importEbook, isChapterLine, maxBookBytes, maxBookTextLength, prepareBook } from './reading-import.mjs';
import { characterCount } from './reading-rules.mjs';

const gutenberg = 'https://www.gutenberg.org';
const gutendex = 'https://gutendex.com';
const wikisource = 'https://zh.wikisource.org';
const mirror = 'https://gutenberg.pglaf.org';
const mirrorService = 'https://www.mirrorservice.org';
const downloadHosts = new Set([gutenberg, 'https://gutenberg.org', mirror, mirrorService]);
const agent = 'FamilyRewardsReading/1.1 (https://github.com/zsy2009/Rewards)';
const maxJson = 4 * 1024 * 1024;
const chapterLimit = 200;
const contentsTitle = /(?:目[ \u3000]*[录錄次]|table of contents|contents)$/iu;
const libraryId = /^(?:gutenberg|wikisource)-[1-9]\d{0,9}$/;
const defaultLibrary = fileURLToPath(new URL('../data/reading-library/', import.meta.url));
const libraryDirectory = () => process.env.REWARDS_READING_LIBRARY || defaultLibrary;
const imports = new Map();
let wikiQueue = Promise.resolve();
let wikiReady = 0;

async function download(address, { limit = maxJson, signal = AbortSignal.timeout(8500), allowed = new Set([new URL(address).origin]) } = {}) {
  let url = new URL(address);
  for (let hop = 0; hop < 4; hop += 1) {
    if (url.protocol !== 'https:' || !allowed.has(url.origin) || url.username || url.password) throw new Error('Invalid book source.');
    const headers = url.origin === wikisource ? { 'User-Agent': agent } : {};
    const response = await fetch(url, { redirect: 'manual', signal, headers });
    if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
      url = new URL(response.headers.get('location'), url);
      await response.body?.cancel();
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      const retryAfter = response.headers.get('retry-after');
      throw Object.assign(new Error('Book source is unavailable.'), { status: response.status, retryAfter });
    }
    if (Number(response.headers.get('content-length')) > limit) {
      await response.body.cancel();
      throw new RequestError(413, '来源文件超过大小限制。');
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > limit) throw new RequestError(413, '来源文件超过大小限制。');
      chunks.push(chunk);
    }
    return { bytes: Buffer.concat(chunks, total), type: response.headers.get('content-type') ?? '' };
  }
  throw new Error('Book source redirected too many times.');
}

async function json(origin, path, params, options) {
  const { bytes } = await download(origin + path + '?' + new URLSearchParams(params), options);
  return JSON.parse(bytes.toString('utf8'));
}

function wikiJson(params, deadline) {
  if (deadline.aborted) return Promise.reject(deadline.reason);
  const task = wikiQueue.then(async () => {
    for (let attempt = 0; ; attempt += 1) {
      await pause(Math.max(0, wikiReady - Date.now()), undefined, { signal: deadline });
      wikiReady = Date.now() + 1200;
      try {
        const data = await json(wikisource, '/w/api.php', params, { signal: AbortSignal.any([deadline, AbortSignal.timeout(8500)]) });
        if (['ratelimited', 'maxlag'].includes(data.error?.code)) {
          throw Object.assign(new Error('Wikimedia is rate limiting requests.'), { status: 429 });
        }
        return data;
      } catch (error) {
        if (error.status === 429 || error.status === 503) {
          const hint = error.retryAfter && /^\d+$/.test(error.retryAfter) ? Number(error.retryAfter) * 1000 : Date.parse(error.retryAfter) - Date.now();
          wikiReady = Math.max(wikiReady, Date.now() + Math.max(2000 * (attempt + 1), hint || 0));
        } else if (error.status && ![500, 502, 504].includes(error.status)) throw error;
        if (attempt >= 2 || deadline.aborted) throw error;
      }
    }
  });
  wikiQueue = task.catch(() => {});
  let onAbort;
  const expiration = new Promise((_, reject) => {
    onAbort = () => reject(deadline.reason);
    deadline.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([task, expiration]).finally(() => deadline.removeEventListener('abort', onAbort));
}

async function readLibraryFile(directory, name, limit) {
  const file = join(directory, name);
  try {
    if ((await stat(file)).size > limit) return null;
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function writeLibraryFile(directory, name, value) {
  const temporary = join(directory, name + '.' + randomUUID() + '.tmp');
  try {
    await writeFile(temporary, JSON.stringify(value), { encoding: 'utf8', flag: 'wx' });
    await rename(temporary, join(directory, name));
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

async function localSearch(query, page) {
  const directory = libraryDirectory();
  const files = await readdir(directory).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const ids = files.filter((name) => name.endsWith('.meta.json')).map((name) => name.slice(0, -10)).filter((id) => libraryId.test(id));
  const fold = (value) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
  const needle = fold(query);
  const matches = (await Promise.all(ids.map(async (id) => {
    const info = await readLibraryFile(directory, id + '.meta.json', 8192);
    if (typeof info?.title !== 'string' || ![info.title, info.author, info.originalTitle].some((value) => typeof value === 'string' && fold(value).includes(needle))) return null;
    try { await stat(join(directory, id + '.json')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const [source, sourceId] = id.split('-');
    const url = source === 'wikisource' ? wikisource + '/?curid=' + sourceId : gutenberg + '/ebooks/' + sourceId;
    return { provider: 'local', id, title: info.title, author: info.author, language: '', url };
  }))).filter(Boolean).sort((a, b) => a.title.localeCompare(b.title, 'zh-CN') || a.id.localeCompare(b.id));
  return { results: matches.slice((page - 1) * 12, page * 12), more: matches.length > page * 12 };
}

function publicGutenberg(item) {
  return item?.copyright === false && Number.isInteger(item.id) && item.title
    && ![...(item.subjects ?? []), ...(item.bookshelves ?? [])].some((label) => /\b(?:erotica|pornography|adult content)\b/i.test(label));
}

async function gutenbergSearch(query, page) {
  const params = { search: query.toLowerCase() };
  if (page > 1) params.page = page;
  const data = await json(gutendex, '/books/', params, { signal: AbortSignal.timeout(5500) });
  const results = (data.results ?? []).filter(publicGutenberg)
    .map((item) => ({
      provider: 'gutenberg', id: item.id, title: item.title, author: item.authors?.map(({ name }) => name).join('、') || '',
      language: item.languages?.join(' / ') || '', url: gutenberg + '/ebooks/' + item.id,
    }));
  return { results, more: Boolean(data.next) };
}

async function wikiSearch(query, page) {
  const data = await wikiJson({
    action: 'query', list: 'search', srsearch: 'intitle:' + query, srnamespace: '0',
    srlimit: '12', sroffset: (page - 1) * 12, format: 'json', formatversion: '2', variant: 'zh-hans',
  }, AbortSignal.timeout(5500));
  if (data.error || !data.query) throw new Error('Wikisource is unavailable.');
  return {
    results: data.query.search.map((item) => ({
      provider: 'wikisource', id: item.pageid, title: item.title, author: '', language: 'zh',
      url: wikisource + '/?curid=' + item.pageid,
    })),
    more: Boolean(data.continue),
  };
}

export async function searchBooks(query, provider, page) {
  const sources = provider === 'all' ? ['local', 'gutenberg', 'wikisource'] : [provider];
  const call = { local: localSearch, gutenberg: gutenbergSearch, wikisource: wikiSearch };
  const results = await Promise.allSettled(sources.map((source) => call[source](query, page)));
  const unavailable = sources.filter((_, index) => results[index].status === 'rejected');
  const available = results.flatMap((item) => item.status === 'fulfilled' ? [item.value] : []);
  const listings = available.flatMap((item) => item.results);
  const localIds = new Set(listings.filter((item) => item.provider === 'local').map((item) => item.id));
  return { results: listings.filter((item) => !localIds.has(`${item.provider}-${item.id}`)),
    more: available.some((item) => item.more), unavailable };
}

async function fetchGutenberg(id) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(14_000)]);
  const idText = String(id);
  const directory = id < 10 ? '0/' : idText.slice(0, -1).split('').join('/') + '/';
  const mirrorDirectory = mirrorService + '/sites/ftp.ibiblio.org/pub/docs/books/gutenberg/' + directory + id + '/';
  const sources = [
    [gutenberg + '/ebooks/' + id + '.epub3.images', 'epub'],
    [gutenberg + '/cache/epub/' + id + '/pg' + id + '.txt', 'txt'],
    [mirrorDirectory + id + '-0.txt', 'txt'],
    [mirrorDirectory + id + '.txt', 'txt'],
    [mirror + '/' + directory + id + '/' + id + '-0.txt', 'txt'],
  ];
  try {
    return await Promise.any(sources.map(async ([url, format]) => {
      const { bytes, type } = await download(url, { limit: maxBookBytes, signal, allowed: downloadHosts });
      if (!bytes.length || /html/i.test(type) || /<!doctype html|<html[\s>]/i.test(bytes.toString('ascii', 0, 512))
          || (format === 'epub' && bytes.toString('ascii', 0, 2) !== 'PK')) {
        throw new Error('Invalid Gutenberg book file.');
      }
      return { bytes, format };
    }));
  } catch {
    throw new RequestError(502, '古腾堡计划的正文暂时无法下载。可打开原站下载，再导入书架。');
  } finally {
    controller.abort();
  }
}

async function wikiPage(location, deadline) {
  let data;
  try {
    data = await wikiJson({
      action: 'parse', ...location, prop: 'text|displaytitle', disableeditsection: '1', disabletoc: '1',
      redirects: '1', format: 'json', formatversion: '2', variant: 'zh-hans',
    }, deadline);
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(502, '维基文库暂时无法取齐正文。可重试、查看本机书库，或导入电子书文件。');
  }
  if (data.error && !['missingtitle', 'nosuchpageid'].includes(data.error.code)) {
    throw new RequestError(502, '维基文库暂时无法提供正文。可查看本机书库或导入电子书文件。');
  }
  if (!data.parse?.text || !data.parse.title) throw new RequestError(422, '维基文库条目缺少可获取的正文。');
  return data.parse;
}

function wikiLink(href) {
  try {
    const url = new URL(href, wikisource + '/wiki/');
    const path = url.pathname.match(/^\/(?:wiki|zh|zh-hans|zh-hant)\/(.+)$/u);
    if (url.origin !== wikisource || !path || url.hash || url.search) return null;
    return decodeURIComponent(path[1]).replaceAll('_', ' ');
  } catch { return null; }
}

function wikiContents(article, rootTitle) {
  const $ = load(article.text);
  $('#headerContainer, .header, .ws-header, .license, .licenseContainer, .mw-editsection, .ws-noexport, .footnotes, .ws-summary, .navbox, .hatnote, .navigation-not-searchable, .printfooter, .toc').remove();
  const main = $('.mw-parser-output').first();
  const content = main.length ? main : $('body');
  const links = new Map();
  content.find('a[href]:not(.new)').each((_, anchor) => {
    const target = wikiLink($(anchor).attr('href'));
    if (!target?.startsWith(rootTitle + '/') || target === article.title || links.has(target)) return;
    const part = target.split('/').at(-1);
    const name = cleanText($(anchor).text()).replace(/\s+/gu, ' ');
    if (isChapterLine(name) || isChapterLine(part) || contentsTitle.test(part)) {
      links.set(target, { target, title: isChapterLine(name) ? name : part, index: contentsTitle.test(part) });
    }
  });
  const text = cleanText(fromHtml(content.html() ?? ''));
  const prose = content.clone();
  prose.find('ul, ol, dl, table, h1, h2, h3, h4').remove();
  const proseWords = characterCount(fromHtml(prose.html() ?? ''));
  const linkedWords = [...links.values()].reduce((sum, link) => sum + characterCount(link.title), 0);
  const hasList = content.find('li a[href], td a[href]').length >= 4;
  const directory = contentsTitle.test(article.title) || (proseWords < 160 && (links.size > 0 || hasList))
    || (links.size >= 2 && characterCount(text) <= linkedWords * 2 + 120);
  if (directory) {
    const entries = [...links.values()];
    const chapters = entries.filter((link) => !link.index);
    return { entries: chapters.length ? chapters : entries };
  }
  return { text };
}

async function fetchWikiBook(id) {
  const deadline = AbortSignal.timeout(240_000);
  const article = await wikiPage({ pageid: id }, deadline);
  const rootTitle = article.title.split('/')[0];
  const first = wikiContents(article, rootTitle);
  const sections = [];
  const visited = new Set([article.title]);
  const queue = [...(first.entries ?? [])];
  let characters = first.text?.length ?? 0;
  if (first.text) sections.push({ text: first.text });
  while (queue.length) {
    const next = queue.shift();
    if (visited.has(next.target)) continue;
    if (visited.size > chapterLimit) throw new RequestError(413, '这部作品章节太多，请按卷或章节搜索导入。');
    visited.add(next.target);
    const chapter = await wikiPage({ page: next.target }, deadline);
    if (!chapter.title.startsWith(rootTitle + '/')) throw new RequestError(422, '部分链接指向其他作品，请按卷或章节搜索导入。');
    if (chapter.title !== next.target && visited.has(chapter.title)) continue;
    visited.add(chapter.title);
    const part = wikiContents(chapter, rootTitle);
    if (part.entries?.length) queue.unshift(...part.entries);
    else if (part.text && characterCount(part.text) >= 40) {
      characters += part.text.length;
      if (characters > maxBookTextLength) throw new RequestError(413, '书籍正文过长，请按卷或章节搜索导入。');
      sections.push({ title: next.title, text: part.text });
    }
    else throw new RequestError(422, `未取得「${next.title}」的正文，请按卷或章节搜索导入。`);
  }
  if (!sections.length || (!first.entries && characterCount(first.text) < 60 && !article.title.includes('/'))) {
    throw new RequestError(422, '这个条目没有可导入的正文。可按完整卷名或章节名搜索。');
  }
  const title = cleanText(load(article.displaytitle || '').text()) || article.title;
  const author = load(article.text)('.ws-author, #ws-author').first().text();
  return { ...prepareBook({ title, author, sections }), format: 'txt', origin: 'wikisource',
    sourceUrl: wikisource + '/?curid=' + id, originalTitle: article.title };
}

export async function importCatalogBook(provider, id) {
  const key = provider === 'local' ? id : `${provider}-${id}`;
  if (typeof key !== 'string' || !libraryId.test(key)) throw new RequestError(400, '书源编号有误。');
  const directory = libraryDirectory();
  const cached = await readLibraryFile(directory, key + '.json', maxBookBytes);
  if (cached?.origin === key.split('-')[0] && Array.isArray(cached.pages) && cached.pages.length && Array.isArray(cached.chapters)) return cached;
  if (provider === 'local') throw new RequestError(404, '本机书库中找不到这本书的正文。');
  if (imports.has(key)) return imports.get(key);

  const pending = (async () => {
    let book;
    if (provider === 'gutenberg') {
      const metadata = await json(gutendex, `/books/${id}/`, {}, { signal: AbortSignal.timeout(5500) }).catch(() => null);
      if (!metadata) throw new RequestError(502, '古腾堡计划暂时无法核对书籍信息。可查看本机书库或导入电子书文件。');
      if (metadata.id !== id || !publicGutenberg(metadata)) throw new RequestError(422, '这本书当前无法从古腾堡计划导入。');
      const { bytes, format } = await fetchGutenberg(id);
      const sourceUrl = gutenberg + '/ebooks/' + id;
      book = { ...await importEbook(id + '.' + format, bytes, { title: metadata.title,
        author: metadata.authors?.map(({ name }) => name).join('、') }), origin: provider, sourceUrl };
    } else book = await fetchWikiBook(id);
    try {
      await mkdir(directory, { recursive: true });
      await writeLibraryFile(directory, key + '.json', book);
      await writeLibraryFile(directory, key + '.meta.json', { title: book.title, author: book.author,
        originalTitle: book.originalTitle });
    } catch (error) { console.warn('本机书库保存失败', error.message); }
    return book;
  })().finally(() => imports.delete(key));
  imports.set(key, pending);
  return pending;
}
