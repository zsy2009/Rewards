import { load } from 'cheerio';
import { RequestError } from './domain.mjs';
import { cleanText, fromHtml, importEbook, maxBookBytes, prepareBook } from './reading-import.mjs';

const gutenberg = 'https://www.gutenberg.org';
const gutendex = 'https://gutendex.com';
const wikisource = 'https://zh.wikisource.org';
const mirror = 'https://gutenberg.pglaf.org';
const mirrorService = 'https://www.mirrorservice.org';
const downloadHosts = new Set([gutenberg, 'https://gutenberg.org', mirror, mirrorService]);
const agent = 'FamilyRewardsReading/1.0 (personal ebook catalog reader)';
const maxJson = 4 * 1024 * 1024;

async function download(address, { limit = maxJson, signal = AbortSignal.timeout(8500), allowed = new Set([new URL(address).origin]) } = {}) {
  let url = new URL(address);
  for (let hop = 0; hop < 4; hop += 1) {
    if (url.protocol !== 'https:' || !allowed.has(url.origin) || url.username || url.password) throw new Error('Invalid book source.');
    const headers = url.origin === wikisource ? { 'Api-User-Agent': agent } : {};
    const response = await fetch(url, { redirect: 'manual', signal, headers });
    if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
      url = new URL(response.headers.get('location'), url);
      await response.body?.cancel();
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error('Book source is unavailable.');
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

async function json(origin, path, params) {
  const { bytes } = await download(origin + path + '?' + new URLSearchParams(params));
  return JSON.parse(bytes.toString('utf8'));
}

async function gutenbergSearch(query, page) {
  const params = { search: query.toLowerCase() };
  if (page > 1) params.page = page;
  const data = await json(gutendex, '/books/', params);
  const results = (data.results ?? []).filter((item) => item.copyright === false && Number.isInteger(item.id) && item.title
    && ![...(item.subjects ?? []), ...(item.bookshelves ?? [])].some((label) => /\b(?:erotica|pornography|adult content)\b/i.test(label)))
    .map((item) => ({
      provider: 'gutenberg', id: item.id, title: item.title, author: item.authors?.map(({ name }) => name).join('、') || '',
      language: item.languages?.join(' / ') || '', url: gutenberg + '/ebooks/' + item.id,
    }));
  return { results, more: Boolean(data.next) };
}

async function wikiSearch(query, page) {
  const data = await json(wikisource, '/w/api.php', {
    action: 'query', list: 'search', srsearch: 'intitle:' + query, srnamespace: '0',
    srlimit: '12', sroffset: (page - 1) * 12, format: 'json', formatversion: '2', variant: 'zh-hans',
  });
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
  const sources = provider === 'all' ? ['gutenberg', 'wikisource'] : [provider];
  const call = { gutenberg: gutenbergSearch, wikisource: wikiSearch };
  const results = await Promise.allSettled(sources.map((source) => call[source](query, page)));
  const unavailable = sources.filter((_, index) => results[index].status === 'rejected');
  if (unavailable.length === sources.length) throw new RequestError(503, '书源暂时无法连接，请稍后重试。');
  const available = results.flatMap((item) => item.status === 'fulfilled' ? [item.value] : []);
  return { results: available.flatMap((item) => item.results), more: available.some((item) => item.more), unavailable };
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
      if (!bytes.length || /html/i.test(type) || (format === 'epub' && bytes.toString('ascii', 0, 2) !== 'PK')) {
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

export async function importCatalogBook(provider, id, display) {
  if (provider === 'gutenberg') {
    const { bytes, format } = await fetchGutenberg(id);
    const sourceUrl = gutenberg + '/ebooks/' + id;
    return { ...await importEbook(id + '.' + format, bytes, display), origin: provider, sourceUrl };
  }
  let data;
  try {
    data = await json(wikisource, '/w/api.php', {
      action: 'parse', pageid: id, prop: 'text', disableeditsection: '1', disabletoc: '1', format: 'json', formatversion: '2',
      variant: 'zh-hans',
    });
  } catch {
    throw new RequestError(502, '维基文库正文暂时无法下载，请稍后重试。');
  }
  if (!data.parse?.text) throw new RequestError(404, '维基文库上找不到这个条目的正文。');
  const $ = load(data.parse.text);
  $('.header, .license, .mw-editsection, .ws-noexport, .footnotes, .ws-summary').remove();
  const main = $('.mw-parser-output').first();
  const content = main.length ? main : $('body');
  const text = cleanText(fromHtml(content.html() ?? ''));
  if (text.length < 60 || (!content.find('p, .poem').length && content.find('a').length >= 4)) {
    throw new RequestError(422, '这个条目主要是目录。请打开原站找到具体卷或章节，再按条目标题搜索。');
  }
  return {
    ...prepareBook({ title: data.parse.title || display.title, author: display.author, sections: [{ text }] }),
    format: 'txt', origin: provider, sourceUrl: wikisource + '/?curid=' + id,
  };
}
