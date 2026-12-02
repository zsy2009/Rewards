import { aiLabels, assistantResult, button, guest, html, icon, library, number, readerScreen, recordScreen, searchScreen, shell, statusPage } from './views.js';
import { createId } from '../request-id.js';

const root = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const dialogContent = document.querySelector('#dialog-content');
const toast = document.querySelector('#toast');
const base = '/api/reading';
const androidApp = navigator.userAgent.includes('FamilyRewardsAndroid/');
const pagePattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const bookPath = (id, path = '') => base + '/books/' + id + path;

const state = {
  user: null, shelf: null, screen: 'library', reader: null, filter: 'all',
  search: { query: '', source: 'all', page: 1, pending: false, results: null, problem: '' },
  history: { records: [], next: null }, font: 'normal',
};
let routeGeneration = 0;
let clock;
let savingClock;
let toastTimeout;
let installPrompt;
let syncingShelf = false;

try {
  const preference = localStorage.getItem('rewards-reader-font');
  if (['small', 'normal', 'large'].includes(preference)) state.font = preference;
} catch { /* Private browsing can disable storage. */ }

async function api(path, body, { keepalive = false } = {}) {
  const headers = state.user ? { 'X-Rewards-User': state.user.id } : {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(path, body === undefined ? { headers } : {
      headers, method: 'POST', body: JSON.stringify(body), keepalive,
    });
  } catch {
    throw new Error('暂时无法连接阅读服务，请联网后重试。');
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) {
    if (response.status === 401 && path !== '/api/login' && state.user && headers['X-Rewards-User'] === state.user.id) {
      showSignIn('登录已过期，请重新登录。');
    }
    throw Object.assign(new Error(payload?.error || '阅读服务暂时无法响应，请稍后重试。'), { status: response.status });
  }
  return payload;
}

function announce(message) {
  clearTimeout(toastTimeout);
  toast.textContent = message;
  toast.hidden = false;
  toastTimeout = setTimeout(() => { toast.hidden = true; }, 4400);
}

function renderDesk(content) {
  root.innerHTML = shell(state.user.name, state.screen, content, !androidApp);
}

function renderLibrary(shelf) {
  const focused = root.contains(document.activeElement) ? document.activeElement.dataset : null;
  state.shelf = shelf;
  renderDesk(library(shelf, state.filter));
  if (focused?.action) {
    const restored = [...root.querySelectorAll('[data-action]')].find((control) =>
      control.dataset.action === focused.action && control.dataset.value === focused.value);
    (restored ?? root.querySelector('.filters button[aria-pressed="true"]'))?.focus({ preventScroll: true });
  }
}

async function syncShelf() {
  if (!state.user || state.screen !== 'library' || !root.querySelector('.library-list') || document.hidden || dialog.open || syncingShelf) return;
  syncingShelf = true;
  const previous = state.shelf;
  const generation = routeGeneration;
  try {
    const shelf = await api(base);
    if (generation === routeGeneration && previous === state.shelf && !document.hidden && !dialog.open
        && JSON.stringify(previous) !== JSON.stringify(shelf)) renderLibrary(shelf);
  } catch (error) {
    if (error.status === 409 && generation === routeGeneration && !dialog.open) await boot();
  } finally {
    syncingShelf = false;
  }
}

function showReader() {
  root.innerHTML = readerScreen(state.reader);
  paintClock();
}

function go(address) {
  const target = '#' + address;
  if (location.hash === target) return route();
  location.hash = target;
}

async function route() {
  if (!state.user) return;
  const generation = ++routeGeneration;
  const leaving = state.reader;
  const saved = discardClock();
  state.reader = null;
  if (dialog.open) dialog.close();
  const hash = location.hash.slice(1);
  const bookId = hash.startsWith('book=') ? hash.slice(5) : null;
  state.screen = pagePattern.test(bookId ?? '') ? 'reader' : ['search', 'history'].includes(hash) ? hash : 'library';
  document.title = ({ library: '我的书架', search: '网络搜书', history: '阅读记录', reader: '阅读器' })[state.screen] + ' · 阅读书房';
  if (state.screen !== 'reader') renderDesk(statusPage('加载中…'));
  else root.innerHTML = statusPage('正在打开书籍…');
  window.scrollTo(0, 0);

  try {
    await saved;
    if (generation !== routeGeneration) return;
    if (leaving?.visits.size || leaving?.visitPoints) {
      const summary = leaving.visits.size ? `本次已保存 ${number(leaving.visits.size)} 页 · ${number(leaving.visitWords)} 字` : '本次阅读已保存';
      announce(summary + (leaving.visitPoints ? ` · +${number(leaving.visitPoints)} 分` : ''));
    }
    if (state.screen === 'reader') {
      const [book, shelf] = await Promise.all([api(bookPath(bookId)), state.shelf ?? api(base)]);
      if (generation !== routeGeneration) return;
      const position = await api(bookPath(bookId, '/position'), { page: book.lastPage, opening: true });
      if (generation !== routeGeneration) return;
      book.lastPage = position.page;
      const pageData = book.format === 'paper' ? null : await api(bookPath(bookId, '/pages/' + book.lastPage));
      if (generation !== routeGeneration) return;
      state.shelf = shelf;
      state.reader = {
        book, pageData, visitId: createId(), visits: new Map(), visitWords: 0, visitPoints: 0, clockError: '',
        font: state.font, moving: false,
      };
      document.title = book.title + ' · 阅读书房';
      showReader();
      beginClock();
      return;
    }
    if (state.screen === 'search') {
      renderDesk(searchScreen(state.search));
      return;
    }
    const [shelf, history] = await Promise.all([api(base), state.screen === 'history' ? api(base + '/history') : null]);
    if (generation !== routeGeneration) return;
    if (history) {
      state.shelf = shelf;
      state.history = history;
      renderDesk(recordScreen(shelf, history.records, history.next));
    } else renderLibrary(shelf);
  } catch (error) {
    if (generation !== routeGeneration) return;
    const message = statusPage(error.message, button(state.screen === 'reader' ? '返回书架' : '重试', state.screen === 'reader' ? 'go' : 'reload', { value: 'library' }));
    if (state.screen === 'reader') root.innerHTML = message;
    else renderDesk(message);
  }
}

async function boot() {
  try {
    const session = await api('/api/session');
    if (state.user?.id !== session.user?.id) state.filter = 'all';
    state.user = session.user;
    state.shelf = null;
    if (state.user) await route();
    else showSignIn();
  } catch (error) {
    root.innerHTML = statusPage(error.message, button('重新连接', 'reload'));
  }
}

function showSignIn(message = '') {
  routeGeneration += 1;
  clearTimeout(clock?.nextPing);
  clock = null;
  state.user = null;
  state.reader = null;
  state.shelf = null;
  state.screen = 'library';
  state.filter = 'all';
  state.history = { records: [], next: null };
  if (dialog.open) dialog.close();
  document.title = '阅读书房 · 家庭积分';
  root.innerHTML = guest();
  if (message) {
    const error = root.querySelector('.form-error');
    error.textContent = message;
    error.hidden = false;
  }
}

function foreground() {
  return document.visibilityState === 'visible' && document.hasFocus() && !dialog.open;
}

function eligible(watch) {
  return clock === watch && state.reader === watch.reader && watch.page === state.reader.pageData?.page && foreground();
}

async function stopRequest(watch, save) {
  if (state.user?.id !== watch.userId) return;
  try {
    const { event } = await api(bookPath(watch.bookId, '/timer/stop'), { id: watch.id, save }, { keepalive: true });
    if (event) logPage(watch, event);
  } catch { /* Completed pages are already stored on the server. */ }
}

function discardClock() {
  const watch = clock;
  if (!watch) return savingClock;
  clock = null;
  clearTimeout(watch.nextPing);
  const stopped = watch.ready ? stopRequest(watch, elapsed(watch) >= 30_000) : watch.started.then(() => stopRequest(watch, false));
  savingClock = stopped.finally(() => {
    savingClock = null;
    beginClock();
  });
  paintClock();
  return savingClock;
}

function elapsed(watch) {
  return watch.ready ? watch.elapsedMs + performance.now() - watch.anchor : 0;
}

function paintClock() {
  const node = document.querySelector('#clock-label');
  const reading = state.reader;
  if (!node || !reading?.pageData) return;
  const result = reading.visits.get(reading.pageData.page);
  const retry = document.querySelector('.clock-retry');
  retry.hidden = !reading.clockError;
  const progress = node.parentElement.querySelector('progress');
  const seconds = result ? 30 : Math.min(30, Math.floor(clock ? elapsed(clock) / 1000 : 0));
  progress.value = seconds;
  const message = result
    ? '本页已保存 · ' + number(result.words) + ' 字'
    : reading.clockError || (!foreground() ? '回到阅读页面后重新计时'
      : clock?.ready ? (seconds === 30 ? '正在核对时长…' : '有效阅读 ' + seconds + ' / 30 秒') : '准备计时…');
  if (node.textContent !== message) node.textContent = message;
}

function logPage(watch, event) {
  const reading = watch.reader;
  const newPage = !reading.visits.has(watch.page);
  if (newPage) {
    reading.visits.set(watch.page, event);
    reading.visitWords += event.words;
    reading.visitPoints += event.points;
    if (event.newWords) {
      reading.book.readPages = Math.min(reading.book.totalPages, reading.book.readPages + 1);
    }
  }
  if (clock?.reader === reading && clock.page === watch.page) {
    clearTimeout(clock.nextPing);
    clock = null;
  }
  if (state.reader !== reading) return;
  const visitCounter = root.querySelector('.reader-counter > span:last-child');
  if (visitCounter) visitCounter.textContent = '本次 ' + number(reading.visitWords) + ' 字';
  if (reading.pageData?.page === watch.page) {
    reading.pageData.counted = true;
    reading.clockError = '';
    const status = root.querySelector('#clock-status');
    if (status) status.textContent = '已保存 ' + number(event.words) + ' 字';
  }
  if (newPage && event.chapters) {
    void api(bookPath(watch.bookId)).then((book) => {
      if (state.reader === reading) reading.book = book;
    }).catch(() => {});
  }
  paintClock();
}

function syncClock(watch, result) {
  if (result.event) {
    logPage(watch, result.event);
    return;
  }
  if (!eligible(watch)) {
    if (clock === watch) discardClock();
    return;
  }
  watch.elapsedMs = result.elapsedMs;
  watch.anchor = performance.now();
  watch.ready = true;
  clearTimeout(watch.nextPing);
  watch.nextPing = setTimeout(() => { void pulse(watch); }, Math.min(5000, Math.max(100, 30_020 - result.elapsedMs)));
  paintClock();
}

function clockFailed(watch, error) {
  if (clock !== watch) return;
  discardClock();
  if (error.status === 404) {
    go('library');
    announce('这本书已从书架移除。');
    return;
  }
  watch.reader.clockError = error.status === 409 ? '本页计时已中断' : '无法保存阅读计时';
  paintClock();
}

async function pulse(watch) {
  if (!eligible(watch)) return;
  try {
    const result = await api(bookPath(watch.bookId, '/timer/pulse'), { id: watch.id }, { keepalive: true });
    syncClock(watch, result);
  } catch (error) {
    clockFailed(watch, error);
  }
}

function beginClock() {
  const reading = state.reader;
  if (clock || savingClock || !reading?.pageData || reading.moving || reading.clockError || !foreground()
      || reading.visits.has(reading.pageData.page)) return;
  const watch = { id: createId(), reader: reading, bookId: reading.book.id, page: reading.pageData.page, userId: state.user.id, ready: false };
  clock = watch;
  paintClock();
  watch.started = api(bookPath(watch.bookId, '/timer/start'), { id: watch.id, page: watch.page, visitId: reading.visitId })
    .then((result) => syncClock(watch, result))
    .catch((error) => clockFailed(watch, error));
}

async function turn(page) {
  const reading = state.reader;
  if (!reading || reading.moving || !Number.isInteger(page) || page < 1 || page > reading.book.totalPages) return;
  if (dialog.open) dialog.close();
  if (page === (reading.pageData?.page ?? reading.book.lastPage)) {
    beginClock();
    return;
  }
  reading.moving = true;
  try {
    await discardClock();
    if (state.reader !== reading) return;
    const id = reading.book.id;
    const pageData = reading.pageData ? await api(bookPath(id, '/pages/' + page)) : null;
    if (state.reader !== reading) return;
    await api(bookPath(id, '/position'), { page });
    if (state.reader !== reading) return;
    reading.book.lastPage = page;
    reading.pageData = pageData;
    reading.clockError = '';
    showReader();
    window.scrollTo(0, 0);
    if (pageData) {
      const pageTitle = root.querySelector('.reading-sheet h1');
      pageTitle.setAttribute('tabindex', '-1');
      pageTitle.focus({ preventScroll: true });
    } else announce('已保存到第 ' + number(page) + ' 页');
  } finally {
    reading.moving = false;
    if (state.reader === reading) beginClock();
  }
}

function openDialog(title, body) {
  discardClock();
  dialogContent.innerHTML = `<div class="dialog-head"><h2 id="dialog-title">${html(title)}</h2>
    <button class="dialog-close" type="button" data-action="close" title="关闭" aria-label="关闭">${icon('close')}</button></div>
    <div class="dialog-body">${body}</div>`;
  if (!dialog.open) dialog.showModal();
}

const formError = '<p class="form-error" role="alert" hidden></p>';
const submit = (label) => `<button class="button button--primary" type="submit">${html(label)}</button>`;

function importDialog() {
  openDialog('导入电子书', `<form class="form-stack" data-form="import">
    <label>选择电子书<input name="file" type="file" accept=".epub,.txt,.pdf,.mobi,.azw,.azw3,.docx,.fb2" required>
      <small>支持 EPUB、TXT、PDF、MOBI、AZW、AZW3、DOCX、FB2，最大 25 MB。</small></label>
    <label>书名（可选）<input name="title" maxlength="160" placeholder="默认使用书内书名或文件名"></label>
    ${formError}${submit('导入书架')}</form>`);
}

function paperDialog() {
  openDialog('添加纸质书', `<form class="form-stack" data-form="new-paper">
    <label>书名<input name="title" maxlength="160" required></label>
    <label>作者（可选）<input name="author" maxlength="120"></label>
    <div class="form-grid"><label>总页数<input name="totalPages" type="number" min="1" max="10000" required></label>
    <label>每页估算字数<input name="wordsPerPage" type="number" min="1" max="3000" value="300" required></label></div>
    <label>当前页<input name="lastPage" type="number" min="1" max="10000" value="1" required></label>
    <label>章节目录（可选）<textarea name="chapters" rows="3" maxlength="70000" placeholder="1 第一章&#10;26 第二章"></textarea>
      <small>每行先填起始页，再用空格隔开章节名。章节读全后可获得积分。</small></label>
    ${formError}${submit('添加到书架')}</form>`);
}

function deleteBookDialog(id) {
  const book = state.shelf?.books.find((entry) => entry.id === id);
  if (!book) return;
  openDialog('删除书籍', `<form class="form-stack" data-form="delete-book" data-book="${html(book.id)}">
    <p class="muted">《${html(book.title)}》会从各设备的书架移到「已删除」。阅读记录和已获得的积分会保留。</p>
    ${formError}<div class="form-actions">${button('取消', 'close')}
      <button class="button button--danger" type="submit">确认删除</button></div></form>`);
}

async function changeBookOnShelf(id, action, form) {
  const generation = routeGeneration;
  await api(bookPath(id, '/' + action), {});
  if (generation !== routeGeneration) return;
  if (form && dialog.open && form.isConnected) dialog.close();
  announce(action === 'delete' ? '已从书架删除' : '已恢复到书架');
  const shelf = await api(base);
  if (generation === routeGeneration) renderLibrary(shelf);
}

function jumpDialog() {
  const { book, pageData } = state.reader;
  openDialog('修改阅读位置', `<form class="form-stack" data-form="jump">
    <label>跳到第几页<input name="page" type="number" min="1" max="${book.totalPages}" value="${pageData?.page ?? book.lastPage}" required>
      <small>共 ${number(book.totalPages)} 页。只更新书签位置，积分根据有效阅读结算。</small></label>
    ${formError}${submit('保存位置')}</form>`);
}

function paperLogDialog() {
  const { book } = state.reader;
  openDialog('记录纸质书阅读', `<form class="form-stack" data-form="paper-log">
    <div class="form-grid">
      <label>起始页<input name="firstPage" type="number" min="1" max="${book.totalPages}" value="${book.lastPage}" required></label>
      <label>结束页（含）<input name="lastPage" type="number" min="1" max="${book.totalPages}" value="${book.lastPage}" required></label>
    </div>
    <div class="form-grid">
      <label>实际用时（分钟）<input name="minutes" type="number" min="0" max="1440" value="0" required></label>
      <label>另加秒数<input name="seconds" type="number" min="0" max="59" value="30" required></label>
    </div>
    <p class="feedback" id="paper-estimate"></p>
    <label class="checkbox"><input name="confirmed" type="checkbox" required>我确认上述每页都读了至少 30 秒。</label>
    ${formError}${submit('保存阅读记录')}</form>`);
  paperEstimate(dialogContent.querySelector('form'));
}

function paperEstimate(form) {
  const first = form.elements.firstPage.valueAsNumber;
  const last = form.elements.lastPage.valueAsNumber;
  const pages = last - first + 1;
  const hint = form.querySelector('#paper-estimate');
  hint.textContent = !Number.isInteger(pages) || pages < 1 ? '请选择有效的页码范围。'
    : '估算 ' + number(pages * state.reader.book.wordsPerPage) + ' 字 · 至少阅读 ' + number(pages * 30) + ' 秒';
}

function chaptersDialog() {
  const { book, pageData } = state.reader;
  if (!book.chapters.length) {
    openDialog('章节目录', book.format === 'paper' ? '<p class="muted">这本纸质书没有填写章节目录。</p>' : `
      <div class="form-stack"><p class="muted">未在文件中识别到章节，可分析正文生成目录。</p>
      <p class="form-error" id="split-error" role="alert" hidden></p>
      ${button('AI 分章节', 'split', { kind: 'primary', symbol: 'sparkle' })}</div>`);
    return;
  }
  const page = pageData?.page ?? book.lastPage;
  openDialog('章节目录', `<ol class="chapter-list">${book.chapters.map(({ title, firstPage, lastPage, completed }) => `<li>
    <button class="chapter-row" type="button" data-action="turn" data-value="${firstPage}" ${firstPage <= page && page <= lastPage ? 'aria-current="location"' : ''}>
      <span>${html(title)}</span><small>${completed ? '已读 · ' : ''}第 ${number(firstPage)} 页</small></button></li>`).join('')}</ol>`);
}

function assistantDialog() {
  const example = state.reader.book.origin === 'sample' ? '例如，林遥在哪里发现了玻璃瓶？' : '输入人物、情节或书中主题';
  openDialog('AI 助读', `<p class="muted">${state.shelf.aiEnabled ? '根据书中原文生成回答，可返回原页核对。'
    : '本地文本分析会提取相关原文，并标出页码。'}</p>
    <div class="assistant-toolbar">${button('故事框架', 'ai-mode', { symbol: 'toc', value: 'outline' })}
      ${button('主要剧情', 'ai-mode', { symbol: 'book', value: 'plot' })}</div>
    <form class="form-stack" data-form="question"><label>原文问答<textarea name="question" rows="2" maxlength="500" placeholder="${html(example)}" required></textarea></label>
      ${submit('提问')}</form>
    <div id="assistant-output" aria-live="polite"></div>`);
}

async function ask(mode, question) {
  const output = dialogContent.querySelector('#assistant-output');
  if (!output || output.dataset.pending) return;
  output.dataset.pending = 'true';
  output.innerHTML = '<p class="feedback">正在整理原文…</p>';
  try {
    const result = await api(bookPath(state.reader.book.id, '/assistant'), { mode, question });
    if (output.isConnected) output.innerHTML = `<div class="assistant-result-heading sr-only">${aiLabels[mode]}</div>${assistantResult(result)}`;
  } catch (error) {
    if (output.isConnected) output.innerHTML = `<p class="form-error" role="alert">${html(error.message)}</p>`;
  } finally {
    delete output.dataset.pending;
  }
}

function rulesDialog() {
  const bonus = Math.floor(state.shelf.streak / 7);
  openDialog('阅读积分规则', `<ul class="rules-list">
    <li><strong>每页至少 30 秒</strong><span>电子书只计当前页在前台连续显示的时间。读满的页会自动保存，同一次打开书籍的阅读汇总成一条记录。</span></li>
    <li><strong>每 600 字 +${1 + bonus} 分</strong><span>首次读完的页面累计字数，余量留到下一次。字数包含文字和数字。</span></li>
    <li><strong>读完一章 +${10 + bonus} 分</strong><span>本章每一页均已有效阅读时结算一次。重读会保留用时和字数记录。</span></li>
    <li><strong>每连续 7 天，两项奖励各加 1 分</strong><span>按北京时间自然日计算。断读后连续天数和加成归零，已经入账的积分保留。</span></li>
    <li><strong>纸质书按实际阅读填写</strong><span>每页使用添加书籍时填写的估算字数，登记读完的页码和用时。</span></li>
    </ul>`);
}

function fontDialog() {
  openDialog('阅读字号', `<div class="button-row">${[['small', '小'], ['normal', '标准'], ['large', '大']].map(([value, label]) =>
    button(label, 'set-font', { kind: state.font === value ? 'primary' : 'soft', value })).join('')}</div>`);
}

async function installApp() {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = null;
    await prompt.prompt();
    return;
  }
  openDialog('安装到设备', '<p class="muted">在安卓 Chrome 的菜单中选择「安装应用」或「添加到主屏幕」。书架、书签和积分会自动保存到当前子女账号。</p>');
}

async function findBooks(query, source, page = 1) {
  if (state.search.pending) return;
  const search = { query: query.trim(), source, page, pending: true, results: null, problem: '' };
  state.search = search;
  renderDesk(searchScreen(search));
  try {
    search.results = await api(base + '/search?' + new URLSearchParams({ q: search.query, source, page }));
  } catch (error) {
    search.problem = error.message;
  } finally {
    search.pending = false;
    if (state.screen === 'search' && state.search === search) renderDesk(searchScreen(search));
  }
}

async function openNewBook(result, message) {
  if (dialog.open) dialog.close();
  announce(result.existing ? '这本书已在书架上' : message);
  go('book=' + result.id);
}

const actions = {
  go,
  reload() { return state.user ? route() : boot(); },
  filter(value) { state.filter = value; renderLibrary(state.shelf); },
  'open-book'(id) { go('book=' + id); },
  'delete-book': deleteBookDialog,
  'restore-book'(id) { return changeBookOnShelf(id, 'restore'); },
  async sample() { await openNewBook(await api(base + '/sample', { id: createId() }), '样书已加入书架'); },
  import: importDialog, 'new-paper': paperDialog, 'paper-log': paperLogDialog,
  jump: jumpDialog, chapters: chaptersDialog, assistant: assistantDialog, font: fontDialog, rules: rulesDialog,
  install: installApp,
  close() { dialog.close(); },
  turn(value) { return turn(Number(value)); },
  'retry-clock'() { state.reader.clockError = ''; beginClock(); },
  'set-font'(value) {
    if (!['small', 'normal', 'large'].includes(value)) return;
    state.font = value;
    state.reader.font = value;
    root.querySelector('.reader').dataset.font = value;
    try { localStorage.setItem('rewards-reader-font', value); } catch { /* Keep the current session's preference. */ }
    dialog.close();
  },
  'ai-mode'(value) { return ask(value); },
  async split() {
    const reading = state.reader;
    const error = dialogContent.querySelector('#split-error');
    error.hidden = true;
    try {
      const result = await api(bookPath(reading.book.id, '/split'), { visitId: reading.visitId });
      reading.visitPoints += result.points;
      if (state.reader !== reading) return;
      reading.book.chapters = result.chapters;
      reading.book.chapterSource = 'ai';
      showReader();
      if (dialog.open) chaptersDialog();
      announce('已生成 ' + number(result.chapters.length) + ' 章');
    } catch (problem) {
      error.textContent = problem.message;
      error.hidden = false;
    }
  },
  'search-example'(value) { return findBooks(value, value === '红楼梦' ? 'all' : 'gutenberg'); },
  'search-local'() { return findBooks('', 'local'); },
  'search-page'(value) { return findBooks(state.search.query, state.search.source, Number(value)); },
  async 'catalog-book'(value, control) {
    const search = state.search;
    const item = search.results?.results[Number(value)];
    if (!item) return;
    const label = control.querySelector('span');
    label.textContent = item.provider === 'local' ? '正在加入…' : '正在获取正文…';
    try {
      const result = await api(base + '/catalog', { id: createId(), provider: item.provider, sourceId: item.id });
      if (state.screen === 'search' && state.search === search) await openNewBook(result, '已加入书架');
      else announce(result.existing ? '这本书已在书架上' : '已加入书架');
    } finally { label.textContent = '加入书架'; }
  },
  async 'more-history'() {
    const offset = state.history.next;
    if (offset == null) return;
    const page = await api(base + '/history?offset=' + offset);
    if (state.screen !== 'history' || state.history.next !== offset) return;
    const recordKey = ({ id, bookId }) => [id, bookId].join('/');
    const ids = new Set(state.history.records.map(recordKey));
    state.history.records.push(...page.records.filter((item) => !ids.has(recordKey(item))));
    state.history.next = page.next;
    renderDesk(recordScreen(state.shelf, state.history.records, state.history.next));
  },
};

function fileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(String(reader.result).split(',', 2)[1]));
    reader.addEventListener('error', () => reject(new Error('无法读取文件，请重新选择。')));
    reader.readAsDataURL(file);
  });
}

function chapterInputs(value) {
  return value.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
    const fields = line.trim().match(/^(\d+)\s+(.+)$/u);
    if (!fields) throw new Error('请在每行填写起始页和章节名，中间用空格隔开。');
    return { page: Number(fields[1]), title: fields[2] };
  });
}

function idFor(form) {
  return form.dataset.requestId || (form.dataset.requestId = createId());
}

const forms = {
  async login(form, data) {
    const result = await api('/api/login', { username: data.get('username'), password: data.get('password') });
    state.user = result.user;
    await route();
  },
  async import(form, data) {
    const file = data.get('file');
    if (!file?.size || file.size > 25 * 1024 * 1024) throw new Error('请选择不超过 25 MB 的电子书文件。');
    await openNewBook(await api(base + '/import', {
      id: idFor(form), filename: file.name, title: data.get('title'), base64: await fileBase64(file),
    }), '电子书已导入');
  },
  async 'new-paper'(form, data) {
    await openNewBook(await api(base + '/paper', {
      id: idFor(form), title: data.get('title'), author: data.get('author'), totalPages: Number(data.get('totalPages')),
      wordsPerPage: Number(data.get('wordsPerPage')), lastPage: Number(data.get('lastPage')), chapters: chapterInputs(data.get('chapters')),
    }), '纸质书已加入书架');
  },
  'delete-book'(form) { return changeBookOnShelf(form.dataset.book, 'delete', form); },
  async 'paper-log'(form, data) {
    const reading = state.reader;
    const result = await api(bookPath(reading.book.id, '/paper-log'), {
      id: idFor(form), firstPage: Number(data.get('firstPage')), lastPage: Number(data.get('lastPage')),
      seconds: Number(data.get('minutes')) * 60 + Number(data.get('seconds')), confirmed: data.get('confirmed') === 'on',
    });
    if (state.reader !== reading) return;
    dialog.close();
    reading.book = await api(bookPath(reading.book.id));
    if (state.reader !== reading) return;
    showReader();
    announce('已记录 ' + number(result.words) + ' 字' + (result.points ? ' · +' + number(result.points) + ' 分' : ''));
  },
  jump(form, data) { return turn(Number(data.get('page'))); },
  search(form, data) { return findBooks(data.get('query'), data.get('source')); },
  question(form, data) { return ask('question', data.get('question')); },
};

document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action]');
  const handler = target && actions[target.dataset.action];
  if (!handler || target.disabled) return;
  target.disabled = true;
  try { await handler(target.dataset.value, target); }
  catch (error) { announce(error.message); }
  finally { target.disabled = false; }
});

document.addEventListener('submit', async (event) => {
  const form = event.target;
  const handler = forms[form.dataset.form];
  if (!handler) return;
  event.preventDefault();
  const submitter = form.querySelector('button[type="submit"]');
  if (submitter?.disabled) return;
  const errorBox = form.querySelector('.form-error');
  if (errorBox) errorBox.hidden = true;
  if (submitter) submitter.disabled = true;
  try { await handler(form, new FormData(form)); }
  catch (error) {
    if (errorBox?.isConnected) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    } else announce(error.message);
  } finally {
    if (submitter) submitter.disabled = false;
  }
});

dialog.addEventListener('input', (event) => {
  const form = event.target.form;
  if (form?.dataset.form === 'paper-log' && state.reader) paperEstimate(form);
});
dialog.addEventListener('close', () => { paintClock(); beginClock(); });
root.addEventListener('toggle', async (event) => {
  const item = event.target;
  if (!item.open || !item.matches('.visit-details') || item.dataset.loaded) return;
  item.dataset.loaded = 'pending';
  const output = item.querySelector('.visit-pages');
  output.textContent = '加载逐页记录…';
  try {
    const { pages } = await api(base + '/history/' + item.dataset.visit + '?' + new URLSearchParams({
      book: item.dataset.book, day: item.dataset.day,
    }));
    output.innerHTML = pages.map(({ page, words, seconds }) => `<p>第 ${number(page)} 页 · ${number(words)} 字 · ${number(seconds)} 秒</p>`).join('');
    item.dataset.loaded = 'true';
  } catch (error) {
    output.textContent = error.message;
    delete item.dataset.loaded;
  }
}, true);
document.addEventListener('keydown', (event) => {
  if (dialog.open || !state.reader?.pageData || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    void turn(state.reader.pageData.page + (event.key === 'ArrowLeft' ? -1 : 1)).catch((error) => announce(error.message));
  }
});

function foregroundChanged() {
  if (foreground()) beginClock();
  else discardClock();
  paintClock();
  void syncShelf();
}

window.addEventListener('hashchange', () => { void route(); });
window.addEventListener('focus', foregroundChanged);
window.addEventListener('blur', () => { discardClock(); paintClock(); });
window.addEventListener('pagehide', discardClock);
window.addEventListener('pageshow', (event) => { if (event.persisted) void boot(); });
document.addEventListener('visibilitychange', foregroundChanged);
window.addEventListener('online', syncShelf);
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
});

setInterval(paintClock, 250);
setInterval(syncShelf, 30_000);
if ('serviceWorker' in navigator && window.isSecureContext) {
  void navigator.serviceWorker.register('/reading/sw.js', { scope: '/reading/' }).catch(() => {});
}
void boot();
