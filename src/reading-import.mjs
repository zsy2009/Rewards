import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { load } from 'cheerio';
import yauzl from 'yauzl';
import { RequestError } from './domain.mjs';
import { characterCount, chaptersFromStarts } from './reading-rules.mjs';

export const maxBookBytes = 25 * 1024 * 1024;
export const maxBookTextLength = 6_000_000;
const maxPages = 25_000;
const formats = new Set(['txt', 'epub', 'pdf', 'mobi', 'azw', 'azw3', 'docx', 'fb2']);
const kindleFormats = new Set(['mobi', 'azw', 'azw3']);
const counted = /[\p{L}\p{N}]/u;
const chapterLine = /^(?:第[零〇一二两兩三四五六七八九十百千万萬0-9０-９]{1,12}[章节節回卷部篇集](?:[　 ：:、.．—-]*.{0,65})?|(?:序章|楔子|尾声|尾聲|终章|終章|后记|後記|引子|前言)(?:[　 ：:、.．—-]+.{0,65})?|(?:chapter|part|book)\s+[IVXLCDM\d]+(?:[.\s:—-]+.{0,65})?|prologue|epilogue)$/iu;
const invisible = new Set(['head', 'script', 'style', 'svg', 'img', 'nav', 'noscript', 'iframe', 'rt', 'rp', 'math']);
const blocks = new Set(['p', 'div', 'section', 'article', 'li', 'br', 'hr', 'blockquote', 'pre', 'tr', 'td', 'h1', 'h2', 'h3', 'h4']);

export function cleanText(value) {
  return String(value ?? '').toWellFormed().replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/[\t \u00a0]+(?=\n|$)/g, '')
    .replace(/\n[ \t]*\n(?:[ \t]*\n)*/g, '\n\n').trim();
}

function label(value, max) {
  return cleanText(value).replace(/\s+/g, ' ').slice(0, max).toWellFormed();
}

function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030', { fatal: true }).decode(bytes);
  }
}

export function isChapterLine(value) {
  return value.length <= 100 && chapterLine.test(value.trim());
}

function namedSections(text) {
  const normalized = cleanText(text);
  const lines = normalized.split('\n');
  const headings = lines.flatMap((line, index) => isChapterLine(line) ? [index] : []);
  const starts = headings.filter((index, i) => characterCount(lines.slice(index + 1, headings[i + 1]).join('')) >= 15);
  if (!starts.length) return [{ text: normalized }];
  return [
    { text: lines.slice(0, starts[0]).join('\n') },
    ...starts.map((start, index) => ({
      title: lines[start].trim(), text: lines.slice(start + 1, starts[index + 1]).join('\n'),
    })),
  ];
}

function paginate(text) {
  const pages = [];
  let start = 0;
  while (start < text.length) {
    let end = start;
    let words = 0;
    let boundary = start;
    for (const char of text.slice(start, start + 6000)) {
      if (counted.test(char)) {
        if (words === 320) break;
        words += 1;
      }
      end += char.length;
      if (words >= 245 && /[\s。！？；.!?;”」』]/u.test(char)) boundary = end;
    }
    if (end < text.length && boundary > start) end = boundary;
    const content = text.slice(start, end).trim();
    const count = characterCount(content);
    if (count) pages.push({ text: content, words: count });
    start = end;
  }
  return pages;
}

export function prepareBook({ title, author, sections, fixedPages = false }) {
  const pages = [];
  const starts = [];
  let length = 0;
  let pendingTitle = '';
  for (const section of sections) {
    let text = cleanText(section.text);
    if (section.title) pendingTitle = label(section.title, 160);
    if (!fixedPages && pendingTitle && text.split('\n', 1)[0] === pendingTitle) text = text.slice(pendingTitle.length).trimStart();
    length += text.length;
    if (length > maxBookTextLength) throw new RequestError(413, '书籍正文过长，请拆成几册再导入。');
    const words = characterCount(text);
    if (!words) continue;
    if (pendingTitle) {
      starts.push({ page: pages.length + 1, title: pendingTitle });
      pendingTitle = '';
    }
    if (fixedPages) pages.push({ text, words, sourcePage: section.sourcePage });
    else for (const page of paginate(text)) pages.push(page);
    if (pages.length > maxPages) throw new RequestError(413, '书籍页数太多，请拆成几册再导入。');
  }
  if (!pages.length) throw new RequestError(422, '这本书没有可读取的正文。扫描版 PDF 需要先转换成可选中文字。');
  return { title: label(title, 160), author: label(author, 120), pages, chapters: chaptersFromStarts(starts, pages.length) };
}

export function stripGutenbergHeader(text) {
  const start = /^\s*\*{3}\s*START OF (?:THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\*{3}[ \t]*$/imu;
  const end = /^\s*\*{3}\s*END OF (?:THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\*{3}[ \t]*$/imu;
  const first = start.exec(text);
  const body = first ? text.slice(first.index + first[0].length) : text;
  const last = end.exec(body);
  return last ? body.slice(0, last.index) : body;
}

function htmlParts(markup, { markers = new Map(), title, headings = false } = {}) {
  const $ = load(markup);
  const parts = [];
  let section = { title, fragments: [] };
  const boundary = (newTitle) => {
    if (section.fragments.length) parts.push({ title: section.title, text: section.fragments.join('') });
    section = { title: newTitle, fragments: [] };
  };
  const stack = $('body').contents().get().reverse();
  while (stack.length) {
    const node = stack.pop();
    if (node === '\n') {
      section.fragments.push('\n');
      continue;
    }
    if (node.type === 'text') {
      section.fragments.push(node.data);
      continue;
    }
    if (node.type !== 'tag' || invisible.has(node.name) || node.attribs.hidden !== undefined) continue;
    const marker = markers.get(node.attribs.id || node.attribs.name);
    if (marker) boundary(marker);
    else if (headings && (node.name === 'h1' || node.name === 'h2')) {
      const name = cleanText($(node).text());
      if (name && name.length <= 120) boundary(name);
    }
    if (blocks.has(node.name)) {
      section.fragments.push('\n');
      stack.push('\n');
    }
    for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push(node.children[index]);
  }
  if (section.fragments.length) parts.push({ title: section.title, text: section.fragments.join('') });
  return parts;
}

export function fromHtml(markup) {
  return htmlParts(markup).map((part) => part.text).join('\n');
}

function tagged($, root, name) {
  return root.find('*').filter((_, node) => node.name?.split(':').at(-1) === name);
}

async function withArchive(bytes, process) {
  const zip = await yauzl.fromBufferPromise(bytes, { lazyEntries: true, autoClose: false });
  try {
    const entries = new Map();
    for await (const entry of zip.eachEntry()) {
      if (entries.size >= 20_000) throw new RequestError(413, '书籍包含过多文件。');
      if (!entry.fileName.endsWith('/')) entries.set(entry.fileName, entry);
    }
    let expanded = 0;
    return await process(async (name) => {
      const entry = entries.get(name);
      if (!entry) return '';
      if ((entry.generalPurposeBitFlag & 1) !== 0) throw new RequestError(422, '请导入无需密码或 DRM 的电子书。');
      expanded += entry.uncompressedSize;
      if (expanded > 50 * 1024 * 1024) throw new RequestError(413, '书籍解压后的正文过大。');
      const stream = await zip.openReadStreamPromise(entry);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      return decode(Buffer.concat(chunks));
    });
  } finally {
    zip.close();
  }
}

function internalLink(base, href) {
  if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/|\\)/i.test(href)) return null;
  try {
    const [file, fragment = ''] = href.split('#', 2).map(decodeURIComponent);
    const path = file ? posix.normalize(posix.join(posix.dirname(base), file)) : base;
    return path.startsWith('../') ? null : { path, fragment };
  } catch {
    return null;
  }
}

async function epub(bytes) {
  return withArchive(bytes, async (entry) => {
    const container = load(await entry('META-INF/container.xml'), { xml: true });
    const packagePath = tagged(container, container.root(), 'rootfile').first().attr('full-path');
    if (!packagePath) throw new RequestError(422, 'EPUB 缺少目录配置。');
    const opf = load(await entry(packagePath), { xml: true });
    const elements = (name) => tagged(opf, opf.root(), name);
    const items = new Map(elements('item').map((_, node) => [node]).get()
      .map(({ attribs: item }) => [item.id, item]));
    const spine = elements('itemref').map((_, node) => node.attribs.linear === 'no' ? null : node.attribs.idref).get();
    const nav = [...items.values()].find((item) => item.properties?.split(/\s+/).includes('nav'));
    const ncx = items.get(elements('spine').attr('toc')) || [...items.values()].find((item) => item['media-type'] === 'application/x-dtbncx+xml');
    const references = new Map();
    function add(base, href, text) {
      const link = internalLink(base, href);
      if (!link || !cleanText(text)) return;
      const markers = references.get(link.path) ?? new Map();
      if (!markers.has(link.fragment)) markers.set(link.fragment, label(text, 160));
      references.set(link.path, markers);
    }
    const navPath = internalLink(packagePath, nav?.href)?.path;
    if (navPath) {
      const $ = load(await entry(navPath));
      const element = $('nav').filter((_, node) => /\btoc\b/.test(node.attribs['epub:type'] ?? node.attribs.role ?? '')).first();
      (element.length ? element : $('nav').first()).find('a[href]').each((_, anchor) => add(navPath, $(anchor).attr('href'), $(anchor).text()));
    }
    const ncxPath = internalLink(packagePath, ncx?.href)?.path;
    if (!references.size && ncxPath) {
      const $ = load(await entry(ncxPath), { xml: true });
      tagged($, $.root(), 'navPoint').each((_, node) => {
        const children = $(node).children();
        const location = children.filter((_, child) => child.name?.split(':').at(-1) === 'content').attr('src');
        const name = children.filter((_, child) => child.name?.split(':').at(-1) === 'navLabel').text();
        add(ncxPath, location, name);
      });
    }
    const sections = [];
    const visited = new Set();
    for (const id of spine) {
      const item = items.get(id);
      const path = internalLink(packagePath, item?.href)?.path;
      if (!path || item === nav || visited.has(path)) continue;
      visited.add(path);
      const markup = await entry(path);
      const markers = references.get(path);
      sections.push(...htmlParts(markup, { markers, title: markers?.get(''), headings: !references.size }));
    }
    const hasChapters = sections.some((section) => section.title && characterCount(section.text));
    return {
      title: elements('title').first().text(),
      author: elements('creator').map((_, node) => opf(node).text()).get().join('、'),
      sections: hasChapters ? sections : namedSections(sections.map(({ text }) => text).join('\n\n')),
    };
  });
}

async function docx(bytes) {
  return withArchive(bytes, async (entry) => {
    const core = load(await entry('docProps/core.xml'), { xml: true });
    const xml = load(await entry('word/document.xml'), { xml: true });
    const paragraphs = [];
    const sections = [];
    let title;
    tagged(xml, xml.root(), 'p').each((_, node) => {
      const paragraph = xml(node);
      const content = paragraph.find('*').map((_, child) => {
        const name = child.name?.split(':').at(-1);
        if (name === 't') return xml(child).text();
        if (name === 'br') return '\n';
        if (name === 'tab') return ' ';
        return null;
      }).get().join('');
      const style = tagged(xml, paragraph, 'pStyle').first().attr('w:val') ?? '';
      if (/^(?:heading[123]|标题[123])$/i.test(style) && cleanText(content)) {
        sections.push({ title, text: paragraphs.splice(0).join('\n\n') });
        title = content;
      } else paragraphs.push(content);
    });
    sections.push({ title, text: paragraphs.join('\n\n') });
    return {
      title: tagged(core, core.root(), 'title').first().text(),
      author: tagged(core, core.root(), 'creator').first().text(),
      sections: sections.some((part) => part.title) ? sections : namedSections(sections.map((part) => part.text).join('\n')),
    };
  });
}

function fb2(bytes) {
  const $ = load(decode(bytes), { xml: true });
  const info = tagged($, $.root(), 'title-info').first();
  const body = tagged($, $.root(), 'body').first();
  const sections = [];
  let title;
  let paragraphs = [];
  tagged($, body, 'p').each((_, node) => {
    const paragraph = $(node);
    if (node.parent?.name === 'title') {
      sections.push({ title, text: paragraphs.join('\n\n') });
      paragraphs = [];
      title = paragraph.text();
    } else paragraphs.push(paragraph.text());
  });
  sections.push({ title, text: paragraphs.join('\n\n') });
  return {
    title: tagged($, info, 'book-title').first().text(),
    author: ['first-name', 'middle-name', 'last-name'].map((name) => tagged($, info, name).first().text()).filter(Boolean).join(' '),
    sections: sections.some((part) => part.title) ? sections : namedSections(sections.map((part) => part.text).join('\n')),
  };
}

async function pdf(bytes) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const directory = (path) => fileURLToPath(new URL(path, import.meta.resolve('pdfjs-dist/package.json'))).replaceAll('\\', '/');
  const task = getDocument({
    data: Uint8Array.from(bytes), disableFontFace: true, useWorkerFetch: false, verbosity: 0,
    cMapUrl: directory('./cmaps/'), cMapPacked: true, standardFontDataUrl: directory('./standard_fonts/'),
    wasmUrl: directory('./wasm/'),
  });
  try {
    const book = await task.promise;
    if (book.numPages > 8000) throw new RequestError(413, 'PDF 页数超过 8000 页，请分册导入。');
    const metadata = await book.getMetadata().catch(() => null);
    const outline = await book.getOutline().catch(() => null);
    const markers = new Map();
    for (const node of (outline ?? []).slice(0, 1200)) {
      if (!node.dest || !node.title) continue;
      try {
        const destination = typeof node.dest === 'string' ? await book.getDestination(node.dest) : node.dest;
        const reference = destination?.[0];
        const index = Number.isInteger(reference) ? reference : reference && await book.getPageIndex(reference);
        if (Number.isInteger(index) && !markers.has(index + 1)) markers.set(index + 1, node.title);
      } catch { /* A broken bookmark should not block the rest of the book. */ }
    }
    const sections = [];
    let length = 0;
    for (let number = 1; number <= book.numPages; number += 1) {
      const page = await book.getPage(number);
      const { items } = await page.getTextContent();
      const text = items.map((item) => item.str === undefined ? '' : item.str + (item.hasEOL ? '\n' : ' ')).join('');
      page.cleanup();
      length += text.length;
      if (length > maxBookTextLength) throw new RequestError(413, 'PDF 正文过长，请拆分后导入。');
      const firstLine = text.split(/\n/).find((line) => line.trim())?.trim() ?? '';
      const title = markers.get(number) || (!markers.size && isChapterLine(firstLine) ? firstLine : undefined);
      sections.push({ title, text, sourcePage: number });
    }
    return { title: metadata?.info?.Title, author: metadata?.info?.Author, sections, fixedPages: true };
  } catch (error) {
    if (error.name === 'PasswordException') throw new RequestError(422, '请先移除 PDF 的打开密码再导入。');
    throw error;
  } finally {
    await task.destroy();
  }
}

async function kindle(bytes, format, scratch) {
  if (bytes.length < 100 || bytes.toString('ascii', 60, 68) !== 'BOOKMOBI') throw new RequestError(422, '无法识别 Kindle 文件格式。');
  const record = bytes.readUInt32BE(78);
  if (record + 40 > bytes.length) throw new RequestError(422, 'Kindle 文件的结构不完整。');
  if (bytes.readUInt16BE(record + 12)) throw new RequestError(422, '请导入无 DRM 的 Kindle 文件。');
  const { initMobiFile, initKf8File } = await import('@lingo-reader/mobi-parser');
  const isKf8 = format === 'azw3' || bytes.readUInt32BE(record + 36) === 8;
  const book = await (isKf8 ? initKf8File : initMobiFile)(Uint8Array.from(bytes), scratch);
  try {
    const metadata = book.getMetadata();
    const markers = new Map();
    for (const entry of book.getToc() ?? []) {
      try {
        const destination = book.resolveHref(entry.href);
        if (destination && !markers.has(destination.id)) markers.set(destination.id, entry.label);
      } catch { /* Skip invalid links in the table of contents. */ }
    }
    const sections = [];
    let length = 0;
    for (const chapter of book.getSpine()) {
      // mobi-parser 0.4.7 exposes reconstructed KF8 text before rewriting styles and images.
      const markup = isKf8 ? book.loadText(chapter) : chapter.text;
      length += markup.length;
      if (length > 40 * 1024 * 1024) throw new RequestError(413, 'Kindle 正文过长，请拆分后导入。');
      for (const part of htmlParts(markup, { title: markers.get(chapter.id), headings: !markers.size })) sections.push(part);
    }
    return {
      title: metadata.title, author: (metadata.author ?? []).join('、'),
      sections: sections.some((part) => part.title) ? sections : namedSections(sections.map((part) => part.text).join('\n')),
    };
  } finally {
    book.destroy();
  }
}

async function parse(bytes, format, scratch) {
  if (format === 'epub') return epub(bytes);
  if (format === 'docx') return docx(bytes);
  if (format === 'fb2') return fb2(bytes);
  if (format === 'pdf') return pdf(bytes);
  if (kindleFormats.has(format)) return kindle(bytes, format, scratch);
  return { sections: namedSections(stripGutenbergHeader(decode(bytes))) };
}

let activeParses = 0;
export async function importEbook(filename, bytes, metadata = {}) {
  const extension = extname(filename);
  const format = extension.toLowerCase().slice(1);
  if (!formats.has(format)) throw new RequestError(415, '请选择 TXT、EPUB、PDF、MOBI、AZW、AZW3、DOCX 或 FB2 文件。');
  if (!bytes.length || bytes.length > maxBookBytes) throw new RequestError(413, '电子书须在 25 MB 以内，且包含正文。');
  if (activeParses >= 2) throw new RequestError(429, '正在导入其他书籍，请稍后再试。');
  activeParses += 1;
  let scratch;
  let worker;
  let timeout;
  try {
    if (kindleFormats.has(format)) scratch = await mkdtemp(join(tmpdir(), 'rewards-reading-'));
    worker = new Worker(new URL(import.meta.url), {
      workerData: { bytes, format, scratch }, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 320 },
    });
    const result = await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new RequestError(422, '解析电子书超时，请尝试拆分文件。')), 45_000);
      worker.once('message', ({ result, error }) => error ? reject(new RequestError(error.status, error.message)) : resolve(result));
      worker.once('error', () => reject(new RequestError(422, '无法读取这本书，请检查文件格式。')));
      worker.once('exit', () => reject(new RequestError(422, '导入未完成，请检查文件后重试。')));
    });
    return {
      ...result, format,
      title: label(metadata.title || result.title || basename(filename, extension), 160) || '未命名书籍',
      author: label(metadata.author || result.author, 120),
    };
  } finally {
    clearTimeout(timeout);
    await worker?.terminate();
    if (scratch) await rm(scratch, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    activeParses -= 1;
  }
}

if (!isMainThread) {
  const { bytes, format, scratch } = workerData;
  try {
    parentPort.postMessage({ result: prepareBook(await parse(Buffer.from(bytes), format, scratch)) });
  } catch (error) {
    parentPort.postMessage({ error: error instanceof RequestError ? { status: error.status, message: error.message }
      : { status: 422, message: '无法提取正文，请检查文件是否损坏、加密或使用扫描图片。' } });
  }
}
