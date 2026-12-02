import { readFile } from 'node:fs/promises';
import { RequestError } from './domain.mjs';
import { createReadingAi } from './reading-ai.mjs';
import { importCatalogBook, searchBooks } from './reading-catalog.mjs';
import { importEbook, maxBookBytes } from './reading-import.mjs';
import { chaptersFromStarts, pageSeconds } from './reading-rules.mjs';

const sample = new URL('reading-sample.txt', import.meta.url);
const providers = new Set(['local', 'gutenberg', 'wikisource']);
const aiModes = new Set(['outline', 'plot', 'question']);
const maxPages = 25_000;

export function createReadingApi(store, { jsonBody, encodedLimit, uploadBytes, text, integer, requestId, reply }) {
  const ai = createReadingAi();

  function paperBook(body) {
    const totalPages = integer(body.totalPages, '总页数', 1, 10000);
    const wordsPerPage = integer(body.wordsPerPage, '每页字数', 1, 3000);
    const lastPage = integer(body.lastPage ?? 1, '当前页', 1, totalPages);
    const rawChapters = body.chapters ?? [];
    if (!Array.isArray(rawChapters) || rawChapters.length > 400) throw new RequestError(400, '最多填写 400 个章节。');
    let previous = 0;
    const chapters = rawChapters.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new RequestError(400, '目录格式有误。');
      const page = integer(entry.page, '章节起始页', previous + 1, totalPages);
      previous = page;
      return { page, title: text(entry.title, '章节名', 160) };
    });
    return {
      id: requestId(body.id), title: text(body.title, '书名', 160), author: text(body.author, '作者', 120, false),
      totalPages, wordsPerPage, lastPage, chapters: chaptersFromStarts(chapters, totalPages), format: 'paper', origin: 'manual',
    };
  }

  return async function reading(request, response, user, apiPath, params) {
    const endpoint = request.method + ' ' + apiPath;
    switch (endpoint) {
      case 'GET /api/reading':
        return reply(response, 200, { ...await store.shelf(user), aiEnabled: ai.enabled });
      case 'GET /api/reading/history': {
        const offset = integer(Number(params.get('offset') ?? '0'), '记录起点', 0, 1_000_000);
        return reply(response, 200, await store.history(user, offset));
      }
      case 'GET /api/reading/search': {
        const provider = params.get('source') || 'all';
        if (provider !== 'all' && !providers.has(provider)) throw new RequestError(400, '请选择有效书源。');
        const page = integer(Number(params.get('page') ?? '1'), '结果页', 1, 1000);
        return reply(response, 200, await searchBooks(text(params.get('q'), '书名或作者', 100, provider !== 'local'), provider, page));
      }
      case 'POST /api/reading/import': {
        const body = await jsonBody(request, encodedLimit(maxBookBytes) + 16 * 1024);
        const id = requestId(body.id);
        const filename = text(body.filename, '文件名', 255);
        const title = text(body.title, '书名', 160, false);
        const book = await importEbook(filename, uploadBytes(body.base64, maxBookBytes, '电子书'), { title });
        return reply(response, 201, await store.addBook(user, { id, ...book, origin: 'file' }));
      }
      case 'POST /api/reading/paper': {
        const body = await jsonBody(request, 512 * 1024);
        return reply(response, 201, await store.addBook(user, paperBook(body)));
      }
      case 'POST /api/reading/sample': {
        const { id } = await jsonBody(request);
        const book = await importEbook('潮汐来信.txt', await readFile(sample), { author: '原创试读' });
        return reply(response, 201, await store.addBook(user, { id: requestId(id), ...book, origin: 'sample' }));
      }
      case 'POST /api/reading/catalog': {
        const body = await jsonBody(request);
        if (!providers.has(body.provider)) throw new RequestError(400, '请选择有效书源。');
        const id = requestId(body.id);
        const sourceId = body.provider === 'local' ? text(body.sourceId, '书源编号', 24)
          : integer(body.sourceId, '书源编号', 1, 1_000_000_000);
        const book = await importCatalogBook(body.provider, sourceId);
        return reply(response, 201, await store.addBook(user, { id, ...book }));
      }
    }

    const visit = apiPath.match(/^\/api\/reading\/history\/([a-f0-9-]+)$/);
    if (request.method === 'GET' && visit) {
      return reply(response, 200, { pages: await store.visitPages(user, {
        visitId: requestId(visit[1]), bookId: requestId(params.get('book')),
      }) });
    }

    const match = apiPath.match(/^\/api\/reading\/books\/([a-f0-9-]+)(?:\/(.+))?$/);
    if (!match) throw new RequestError(404, '没有这个阅读功能。');
    const [, rawId, path = ''] = match;
    const bookId = requestId(rawId);
    if (request.method === 'GET') {
      if (!path) return reply(response, 200, await store.book(user, bookId));
      const pageRoute = path.match(/^pages\/([0-9]+)$/);
      if (pageRoute) return reply(response, 200, await store.page(user, bookId, integer(Number(pageRoute[1]), '页码', 1, maxPages)));
    }
    if (request.method === 'POST') {
      const body = await jsonBody(request);
      switch (path) {
        case 'delete':
        case 'restore':
          return reply(response, 200, await store.setBookDeleted(user, bookId, path === 'delete'));
        case 'position':
          return reply(response, 200, await store.position(user, bookId, integer(body.page, '页码', 1, maxPages), body.opening === true));
        case 'timer/start':
          return reply(response, 200, await store.startTimer(user, bookId, {
            id: requestId(body.id), visitId: requestId(body.visitId), page: integer(body.page, '页码', 1, maxPages),
          }));
        case 'timer/pulse':
          return reply(response, 200, await store.pulse(user, bookId, requestId(body.id)));
        case 'timer/stop':
          return reply(response, 200, await store.stopTimer(user, bookId, requestId(body.id), body.save === true));
        case 'paper-log': {
          if (body.confirmed !== true) throw new RequestError(400, '请确认这次记录的每一页都阅读了至少 30 秒。');
          const result = await store.paper(user, bookId, {
            id: requestId(body.id), firstPage: integer(body.firstPage, '起始页', 1, maxPages),
            lastPage: integer(body.lastPage, '结束页', 1, maxPages), seconds: integer(body.seconds, '阅读秒数', pageSeconds, 86400),
          });
          return reply(response, 201, result);
        }
        case 'split': {
          const visitId = body.visitId == null ? undefined : requestId(body.visitId);
          const book = await store.book(user, bookId);
          if (book.format === 'paper') throw new RequestError(400, '分章需要电子正文。');
          if (book.chapterSource !== 'none') return reply(response, 200, { chapters: book.chapters, points: 0 });
          const { starts, engine } = await ai.split(await store.text(user, bookId));
          return reply(response, 200, { ...await store.saveSplit(user, bookId, starts, visitId), engine });
        }
        case 'assistant': {
          if (!aiModes.has(body.mode)) throw new RequestError(400, '请选择助读方式。');
          const question = body.mode === 'question' ? text(body.question, '问题', 500) : null;
          return reply(response, 200, await ai.help(await store.text(user, bookId), body.mode, question));
        }
      }
    }
    throw new RequestError(404, '没有这个阅读功能。');
  };
}
