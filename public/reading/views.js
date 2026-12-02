const shapes = {
  book: '<path d="M12 6c-3.2-2.4-6.2-2.8-9-1.8v13.2c3-1 6-.5 9 1.8 3-2.3 6-2.8 9-1.8V4.2c-2.8-1-5.8-.6-9 1.8Zm0 0v13.2"/>',
  shelf: '<rect x="3.5" y="4" width="4" height="15" rx="1"/><rect x="9.5" y="4" width="4" height="15" rx="1"/><path d="m15.5 5 3.7-1L23 18l-3.7 1z"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  history: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.4v4.9l3.6 2.2"/>',
  back: '<path d="m10 5-7 7 7 7M3 12h17"/>',
  arrow: '<path d="M4 12h15m-5-5 5 5-5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  up: '<path d="M12 16V4m-4 4 4-4 4 4M4 16v4h16v-4"/>',
  download: '<path d="M12 4v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',
  point: '<path d="m12 2.8 2.5 6.3 6.7 2.9-6.7 2.8L12 21.2l-2.6-6.4L2.7 12l6.7-2.9L12 2.8Z"/>',
  flame: '<path d="M13.5 3c.2 3-1 4.5-2.4 6-1-.8-1.4-1.5-1.5-2.5C6.6 9 5 11.2 5 14.3a7 7 0 1 0 14 0c0-3-1.6-6.9-5.5-11.3Z"/><path d="M12.2 12.5c-1.8 1.5-2.7 2.5-2.7 4.1a2.5 2.5 0 0 0 5 0c0-1.4-.8-2.8-2.3-4.1Z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  toc: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.1M4 12h.1M4 18h.1"/>',
  bookmark: '<path d="M6 4h12v16l-6-4-6 4V4Z"/>',
  sparkle: '<path d="m10 3 2 5 5 2-5 2-2 5-2-5-5-2 5-2 2-5Zm8 11 1 2.5 2.5 1-2.5 1-1 2.5-1-2.5-2.5-1 2.5-1 1-2.5Z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  external: '<path d="M13 5h6v6m0-6-8 8m7 0v6H5V6h6"/>',
  font: '<path d="m3 19 5.6-14L14 19M5 15h7m3.5 4 3-8 3 8m-4.8-2.5h3.6"/>',
};

const countFormatter = new Intl.NumberFormat('zh-CN');
const dayFormatter = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'long' });
const timeFormatter = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const weekDays = '日一二三四五六';
const sample = { title: '潮汐来信', author: '原创试读', format: 'txt', origin: 'sample' };
const nav = [['library', '我的书架', 'shelf'], ['search', '网络搜书', 'search'], ['history', '阅读记录', 'history']];
export const sourceLabels = { all: '全部书源', local: '本机书库', gutenberg: '古腾堡计划', wikisource: '维基文库' };
export const aiLabels = { outline: '故事框架', plot: '主要剧情', question: '原文问答' };

export const number = (value) => countFormatter.format(value);
export const formatLabel = (book) => book.format === 'paper' ? '纸质书' : book.format.toUpperCase();
const date = (day) => new Date(day + 'T12:00:00+08:00');
const percentage = (book) => Math.floor(100 * book.readPages / book.totalPages);
const progressBar = (book) => `<progress aria-label="有效阅读进度" max="${book.totalPages}" value="${book.readPages}"></progress>`;

export function html(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

export function icon(name, extra = '') {
  return `<svg class="icon ${extra}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[name]}</svg>`;
}

export function button(label, action, { symbol, kind = 'soft', value, disabled = false } = {}) {
  return `<button type="button" class="button button--${kind}" data-action="${action}"${value == null ? '' : ` data-value="${html(value)}"`}${disabled ? ' disabled' : ''}>${symbol ? icon(symbol) : ''}<span>${html(label)}</span></button>`;
}

function cover(book, variant = '') {
  const palette = [...book.title].reduce((total, char) => total + char.codePointAt(0), 0) % 5;
  return `<span class="book-cover cover--${palette} ${variant} ${book.origin === 'sample' ? 'cover--sample' : ''}" aria-hidden="true">
    ${book.origin === 'sample' ? '<img src="/reading/tide-letters.webp" alt="">' : '<span class="cover-border"></span>'}
    <span class="cover-type"><span>${html(book.title)}</span>${book.author ? `<small>${html(book.author)}</small>` : ''}</span>
  </span>`;
}

function brand() {
  return `<a class="brand" href="/reading/"><span class="brand-mark">${icon('book')}</span><span>阅读书房<small>家庭积分</small></span></a>`;
}

function header(title, subtitle, actions = '') {
  return `<header class="desk-header"><div>${subtitle ? `<p class="overline">${html(subtitle)}</p>` : ''}<h1>${html(title)}</h1></div>${actions ? `<div class="header-actions">${actions}</div>` : ''}</header>`;
}

export function shell(name, view, content, showInstall) {
  return `<div class="workspace">
    <aside class="sidebar">
      ${brand()}
      <nav class="main-nav" aria-label="阅读书房">
        ${nav.map(([id, label, symbol]) => `<a class="nav-item" href="${id === 'library' ? '#library' : '#' + id}" ${id === view ? 'aria-current="page"' : ''}>${icon(symbol)}<span>${label}</span></a>`).join('')}
      </nav>
      <div class="sidebar-footer">
        ${showInstall ? `<button type="button" class="nav-item install-app" data-action="install">${icon('download')}<span>安装应用</span></button>` : ''}
        <a class="nav-item" href="/">${icon('back')}<span>返回家庭积分</span></a>
        <div class="sidebar-account"><span class="avatar">${html([...name][0])}</span><span><strong>${html(name)}</strong><small>子女账号</small></span></div>
      </div>
    </aside>
    <main class="desk" id="main">${content}</main>
  </div>`;
}

export function guest() {
  return `<main class="guest">
    <section class="guest-form">
      ${brand()}
      <div>
        <h1>打开你的书架</h1>
        <p class="muted">登录家庭积分子女账号，书架、书签和积分会自动同步。</p>
        <form class="form-stack" data-form="login">
          <label>登录名<input name="username" autocomplete="username" autocapitalize="none" required maxlength="32"></label>
          <label>密码<input name="password" type="password" autocomplete="current-password" required maxlength="128"></label>
          <p class="form-error" role="alert" hidden></p>
          <button type="submit" class="button button--primary">登录阅读书房 ${icon('arrow')}</button>
        </form>
        <a class="text-link" href="/">${icon('back')}返回家庭积分</a>
      </div>
    </section>
    <aside class="guest-cover" aria-label="《潮汐来信》封面">
      <img src="/reading/tide-letters.webp" alt="">
      <div><span>书房原创试读</span><strong>潮汐来信</strong></div>
    </aside>
  </main>`;
}

export function statusPage(message, action = '') {
  return `<section class="initial-status"><div>${icon('book')}<p>${html(message)}</p>${action}</div></section>`;
}

function week(shelf) {
  const active = new Map(shelf.daily.map((item) => [item.day, item.words]));
  const current = new Date(shelf.day + 'T00:00:00Z').getTime();
  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(current - (6 - index) * 86400000);
    const key = day.toISOString().slice(0, 10);
    const words = active.get(key) ?? 0;
    return `<li aria-label="${key} 阅读 ${number(words)} 字" title="${key} · ${number(words)} 字">
      <span>${weekDays[day.getUTCDay()]}</span><span class="day-mark${words ? ' is-read' : ''}${key === shelf.day ? ' is-today' : ''}">${words ? icon('check') : ''}</span>
    </li>`;
  }).join('');
}

function readStats(shelf, title = '今日阅读') {
  const bonus = Math.floor(shelf.streak / 7);
  return `<section class="stats-card">
    <header><h2>${title}</h2>${button('规则', 'rules', { kind: 'plain', symbol: 'info' })}</header>
    <dl class="metrics">
      <div><dt>阅读字数</dt><dd>${number(shelf.wordsToday)} <small>字</small></dd></div>
      <div><dt>阅读积分</dt><dd>${shelf.pointsToday > 0 ? '+' : ''}${number(shelf.pointsToday)} <small>分</small></dd></div>
    </dl>
    <div class="streak"><span class="streak-icon">${icon('flame')}</span>
      <div><strong>连续 ${number(shelf.streak)} 天</strong><small>${bonus ? `两项奖励各 +${number(bonus)} 分` : '连续 7 天解锁加成'}</small></div>
    </div>
    <ol class="week" aria-label="最近七天阅读">${week(shelf)}</ol>
  </section>`;
}

function hero(book) {
  const featured = book ?? sample;
  return `<section class="hero ${featured.origin === 'sample' ? 'hero--sample' : ''}">
    <div class="hero-copy">
      <p class="hero-kicker">${icon('bookmark')}${book ? '当前阅读' : '书房试读'}</p>
      <h2>${html(featured.title)}</h2>
      ${book ? `<div class="hero-progress">${progressBar(book)}<p>当前第 ${number(book.lastPage)} 页 <span>·</span> 有效阅读 ${percentage(book)}%</p></div>`
        : '<p class="hero-description">一只退潮后出现的玻璃瓶，指向一封迟到多年的信。</p>'}
      ${book ? button(book.format === 'paper' ? '打开读书记录' : '继续阅读', 'open-book', { kind: 'primary', symbol: 'arrow', value: book.id })
        : button('打开样书', 'sample', { kind: 'primary', symbol: 'arrow' })}
    </div>
    <div class="hero-art">${cover(featured, 'hero-book')}</div>
  </section>`;
}

function bookCard(book, deleted) {
  const title = html(book.title);
  const copy = `
    ${cover(book)}
    <span class="book-card-copy"><strong>${title}</strong>
      <span class="book-byline">${book.author ? html(book.author) + ' · ' : ''}${formatLabel(book)}</span>
      ${deleted ? '' : `${progressBar(book)}<span class="book-byline">已读 ${number(book.readPages)} / ${number(book.totalPages)} 页</span>`}
    </span>`;
  const id = html(book.id);
  const action = deleted ? '恢复' : '删除';
  return `<article class="book-card">${deleted ? `<div class="book-card-body">${copy}</div>`
    : `<button class="book-card-body" type="button" data-action="open-book" data-value="${id}" aria-label="打开《${title}》">${copy}</button>`}
    <button type="button" class="book-action${deleted ? '' : ' book-action--delete'}"
      data-action="${deleted ? 'restore-book' : 'delete-book'}" data-value="${id}" aria-label="${action}《${title}》">${action}</button>
  </article>`;
}

export function library(shelf, filter) {
  const deleted = filter === 'deleted';
  const books = deleted ? (shelf.deletedBooks ?? [])
    : shelf.books.filter((book) => filter === 'all' || (book.format === 'paper') === (filter === 'paper'));
  const filters = [['all', '全部'], ['ebook', '电子书'], ['paper', '纸质书'], ['deleted', '已删除']];
  const emptyTitle = { all: '书架还是空的', ebook: '还没有电子书', paper: '还没有纸质书', deleted: '没有已删除的书籍' };
  const emptyNote = { all: '导入自己的电子书，或从公开书库搜索。', ebook: '导入自己的电子书，或从公开书库搜索。',
    paper: '添加纸质书后，可以按页记录阅读和积分。' };
  return `${header('我的书架', dayFormatter.format(date(shelf.day)),
    button('网络搜书', 'go', { symbol: 'search', value: 'search' }) + button('导入电子书', 'import', { kind: 'primary', symbol: 'up' }))}
  <div class="overview-grid">${hero(shelf.books[0])}${readStats(shelf)}</div>
  <section class="library-list">
    <div class="section-head"><div><h2>${deleted ? '已删除' : '书架'}</h2><span>${number(deleted ? books.length : shelf.books.length)} 本</span></div>
      ${button('添加纸质书', 'new-paper', { kind: 'soft', symbol: 'plus' })}
    </div>
    <div class="filters" aria-label="筛选书籍">${filters.map(([id, title]) =>
      `<button type="button" data-action="filter" data-value="${id}" aria-pressed="${id === filter}">${title}</button>`).join('')}</div>
    ${books.length ? `<div class="book-grid">${books.map((book) => bookCard(book, deleted)).join('')}</div>` : `<div class="empty empty--inline">
      <span class="empty-icon">${icon(filter === 'paper' ? 'book' : 'shelf')}</span>
      <div><strong>${emptyTitle[filter]}</strong>${emptyNote[filter] ? `<p>${emptyNote[filter]}</p>` : ''}</div>
    </div>`}
  </section>`;
}

export function searchScreen(search) {
  const { query, source, page, pending, results, problem } = search;
  const browsingLocal = source === 'local' && !query && results;
  const empty = browsingLocal ? '本机书库暂无书籍' : query ? '没有找到符合条件的书籍' : '搜索书名或作者';
  return `${header('网络搜书', '', button('本机书库', 'search-local', { symbol: 'shelf' })
      + button('导入电子书', 'import', { kind: 'primary', symbol: 'up' }))}
    <section class="search-panel">
      <form class="search-form" data-form="search">
        <label class="search-input">${icon('search')}<span class="sr-only">书名或作者</span>
          <input type="search" name="query" placeholder="输入书名或作者" value="${html(query)}" maxlength="100" required></label>
        <label><span class="sr-only">书源</span><select name="source">${Object.entries(sourceLabels)
          .map(([value, label]) => `<option value="${value}"${source === value ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
        <button type="submit" class="button button--primary"${pending ? ' disabled' : ''}>${pending ? '搜索中…' : '搜索'}</button>
      </form>
      ${!query && !browsingLocal ? `<div class="search-suggestions"><span>试试</span>${['Alice', 'Pride and Prejudice', '红楼梦'].map((value) =>
        button(value, 'search-example', { kind: 'plain', value })).join('')}</div>` : ''}
    </section>
    ${problem ? statusPage(problem) : pending ? statusPage('正在查找书籍…') : `<section class="results-section">
      ${query || browsingLocal ? `<div class="section-head"><div><h2>${browsingLocal ? '本机书库' : '搜索结果'}</h2><span>第 ${number(page)} 页</span></div></div>` : ''}
      ${results?.unavailable.length ? `<p class="source-warning">${results.unavailable.map((provider) => sourceLabels[provider]).join('、')}暂时无法连接。可查看本机书库或导入电子书。</p>` : ''}
      ${results?.results.length ? `<ul class="result-list">${results.results.map((item, index) => `<li>
        <div class="result-icon">${icon('book')}</div><div class="result-copy"><h3>${html(item.title)}</h3>
          <p>${item.author ? html(item.author) + ' · ' : ''}${sourceLabels[item.provider]}${item.language ? ' · ' + html(item.language) : ''}</p></div>
        <div class="result-actions"><a class="source-link" href="${html(item.url)}" target="_blank" rel="noopener noreferrer">原站 ${icon('external')}</a>
          ${button('加入书架', 'catalog-book', { symbol: 'plus', value: index })}</div>
      </li>`).join('')}</ul>` : `<div class="empty"><span class="empty-icon">${icon('search')}</span><strong>${empty}</strong>
        <p>${browsingLocal ? '成功从在线书源取得的正文会保存到这里。' : query ? '可以换一种拼写，或选择其他书源。' : '可搜索本机书库、古腾堡计划及中文维基文库。'}</p></div>`}
      ${results && (results.more || page > 1) ? `<div class="pagination">
        ${button('上一页', 'search-page', { symbol: 'back', value: page - 1, disabled: page === 1 })}
        ${button('下一页', 'search-page', { symbol: 'arrow', value: page + 1, disabled: !results.more })}
      </div>` : ''}
    </section>`}`;
}

function range(first, last) {
  return first === last ? `第 ${number(first)} 页` : `第 ${number(first)}–${number(last)} 页`;
}

export function recordScreen(shelf, records, next) {
  const byDay = new Map();
  for (const record of records) {
    if (!byDay.has(record.day)) byDay.set(record.day, []);
    byDay.get(record.day).push(record);
  }
  return `${header('阅读记录', '')}
    <div class="record-summary"><div><span>累计阅读积分</span><strong>${number(shelf.pointsTotal)} <small>分</small></strong></div>
      <div><span>本日有效字数</span><strong>${number(shelf.wordsToday)} <small>字</small></strong></div>
      <div><span>下次计分进度</span><strong>${number(shelf.remainder)} <small>/ 600 字</small></strong></div>
      ${button('积分规则', 'rules', { kind: 'plain', symbol: 'info' })}
    </div>
    <section class="record-list">
      ${records.length ? [...byDay].map(([day, entries]) => `<div class="record-day"><h2>${day === shelf.day ? '今天' : dayFormatter.format(date(day))}</h2>
        <ul>${entries.map((entry) => `<li>
          <span class="record-icon">${icon(entry.kind === 'chapters' ? 'toc' : 'book')}</span>
          <div><strong>${html(entry.title)}</strong><p>${entry.kind === 'chapters' ? '目录生成后结算'
            : entry.pages === entry.lastPage - entry.firstPage + 1 ? range(entry.firstPage, entry.lastPage) : '有效阅读 ' + number(entry.pages) + ' 页'}
            ${entry.kind === 'paper' ? ' · 纸质书估算' : ''} · ${timeFormatter.format(new Date(entry.createdAt))}</p></div>
          <div class="record-words">${entry.words ? number(entry.words) + ' 字' : ''}${entry.seconds ? `<small>${number(entry.seconds)} 秒</small>` : ''}
            ${entry.chapters ? `<small>完成 ${number(entry.chapters)} 章</small>` : ''}</div>
          <span class="record-points${entry.points ? ' is-positive' : ''}">${entry.points ? '+' : ''}${number(entry.points)} 分</span>
          ${entry.kind === 'ebook' ? `<details class="visit-details" data-visit="${entry.id}" data-book="${entry.bookId}" data-day="${entry.day}">
            <summary>逐页记录</summary><div class="visit-pages"></div></details>` : ''}
        </li>`).join('')}</ul></div>`).join('') : `<div class="empty"><span class="empty-icon">${icon('history')}</span>
        <strong>还没有阅读记录</strong><p>阅读电子书满 30 秒，或手动记录纸质书阅读。</p></div>`}
      ${next != null ? `<div class="pagination">${button('加载更多记录', 'more-history', { symbol: 'history' })}</div>` : ''}
    </section>`;
}

export function readerScreen(readerState) {
  const { book, pageData, font } = readerState;
  const page = pageData?.page ?? book.lastPage;
  const paper = book.format === 'paper';
  const chapter = book.chapters.find(({ firstPage, lastPage }) => page >= firstPage && page <= lastPage);
  return `<div class="reader" data-font="${font}">
    <header class="reader-top">
      <a class="reader-back" href="#library">${icon('back')}<span>书架</span></a>
      <div class="reader-title"><strong>${html(book.title)}</strong><small>${html(book.author || formatLabel(book))}</small></div>
      <div class="reader-tools">
        ${button('目录', 'chapters', { symbol: 'toc', kind: 'plain' })}
        ${button(paper ? '改位置' : '跳页', 'jump', { symbol: 'bookmark', kind: 'plain' })}
        ${paper ? '' : button('字号', 'font', { symbol: 'font', kind: 'plain' }) + button('AI 助读', 'assistant', { symbol: 'sparkle' })}
      </div>
    </header>
    ${paper ? `<main class="paper-stage"><section class="paper-sheet">
      ${cover(book, 'paper-cover')}
      <div class="paper-copy"><p class="overline">纸质书</p><h1>${html(book.title)}</h1>
        ${book.author ? `<p class="muted">${html(book.author)}</p>` : ''}
        <dl class="paper-metrics"><div><dt>书签位置</dt><dd>${number(page)} / ${number(book.totalPages)} 页</dd></div>
          <div><dt>已有效阅读</dt><dd>${number(book.readPages)} 页</dd></div>
          <div><dt>每页估算</dt><dd>${number(book.wordsPerPage)} 字</dd></div></dl>
        ${progressBar(book)}<div class="button-row">${button('记录阅读', 'paper-log', { kind: 'primary', symbol: 'plus' })}
          ${button('修改位置', 'jump', { symbol: 'bookmark' })}</div>
      </div>
    </section></main>` : `<main class="reading-stage">
      <article class="reading-sheet">
        <header><p class="overline">${pageData.sourcePage ? '原 PDF 第 ' + number(pageData.sourcePage) + ' 页' : formatLabel(book) + ' · 第 ' + number(page) + ' 页'}</p>
          <h1>${html(chapter?.title ?? book.title)}</h1></header>
        <div class="reading-text">${html(pageData.text)}</div>
        ${pageData.counted ? '<p class="saved-badge">本页已计入有效进度</p>' : ''}
      </article>
      ${book.sourceUrl ? `<p class="reader-source">书源 <a href="${html(book.sourceUrl)}" target="_blank" rel="noopener noreferrer">${sourceLabels[book.origin]} ${icon('external')}</a></p>` : ''}
    </main>
    <footer class="reader-footer">
      <div class="reader-footer-inner">
        ${button('上一页', 'turn', { symbol: 'back', value: page - 1, disabled: page <= 1 })}
        <div class="reader-counter">
          <strong><span>${number(page)}</span> / ${number(book.totalPages)}</strong>
          <span class="counter-dot">·</span><span>本页 ${number(pageData.words)} 字</span>
          <span class="counter-dot">·</span><span>本次 ${number(readerState.visitWords)} 字</span>
        </div>
        ${button('下一页', 'turn', { symbol: 'arrow', kind: 'primary', value: page + 1, disabled: page >= book.totalPages })}
        <div class="clock">
          ${icon('history')}<progress max="30" value="0" aria-label="本页有效阅读计时"></progress>
          <span id="clock-label">准备计时</span>
          <button class="clock-retry" type="button" data-action="retry-clock" hidden>重新计时</button>
          <span class="sr-only" id="clock-status" role="status"></span>
        </div>
      </div>
    </footer>`}
  </div>`;
}

export function assistantResult(result) {
  const sources = (refs) => refs?.length ? `<ul class="source-excerpts">${refs.map(({ page, text }) => `<li>
    <button type="button" class="page-ref" data-action="turn" data-value="${page}">第 ${number(page)} 页 ${icon('arrow')}</button>
    <p>${html(text)}</p></li>`).join('')}</ul>` : '';
  return `<div class="assistant-result">
    <p class="overline">${result.engine === 'model' ? '语言模型整理' : '本地原文摘录'}</p>
    ${result.answer ? `<p class="assistant-answer">${html(result.answer)}</p>` : ''}
    ${result.sections ? result.sections.map((section) => `<section class="assistant-section"><h3>${html(section.title)}</h3>${sources(section.refs)}</section>`).join('') : sources(result.refs)}
  </div>`;
}
