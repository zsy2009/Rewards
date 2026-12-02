import { getVocabularyValues, resetVocabularyState, reviewChoices, vocabularyForm, vocabularyResults, vocabularyScreen, wireVocabularyForm } from './vocabulary.js';
import { changeReason, recordPointForm, recordRedemptionForm, recordTaskForm, recordsScreen } from './record-management.js';
import { createId } from './request-id.js';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const dialogContent = document.querySelector('#dialog-content');
const toast = document.querySelector('#toast');
const profile = location.pathname === '/admin/' ? 'admin' : location.pathname === '/parent/' ? 'parent' : 'child';
const apiPrefix = profile === 'child' ? '' : `/${profile}`;
const entryPaths = { child: '/', parent: '/parent/' };
const roleNames = { child: '子女', parent: '家长', admin: '管理员' };
const androidApp = navigator.userAgent.includes('FamilyRewardsAndroid/');
const androidVersion = navigator.userAgent.match(/FamilyRewardsAndroid\/([0-9][\w.+-]{0,63}) FamilyRewardsBuild\/([1-9][0-9]{0,9})(?=\s|$)/u);

const state = {
  user: null, data: null, family: null, view: 'overview', category: '', status: '', limit: 30, childId: null,
  vocabulary: null, vocabView: resetVocabularyState(), vocabPreferences: null,
  records: null, recordChildId: null, recordTab: 'tasks', recordLimit: 30,
};
let uploadPreview;
let toastTimer;
let refreshVersion = 0;
let refreshing = false;
let versionTaps = 0;

const icons = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="3" width="7" height="7" rx="1.4"/><rect x="3" y="14" width="7" height="7" rx="1.4"/><rect x="14" y="14" width="7" height="7" rx="1.4"/>',
  list: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 9h6M9 13h6M9 17h4"/>',
  exchange: '<path d="M3 7h16l-4-4m4 4-4 4M21 17H5l4-4m-4 4 4 4"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.8" fill="white"/><circle cx="15" cy="17" r="2.8" fill="white"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
  logout: '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4m4-4 4-4-4-4m4 4H9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M4 12h15m-5-5 5 5-5 5"/>',
  up: '<path d="M4 16l6-6 4 4 6-7m-5 0h5v5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  calendar: '<rect x="4" y="6" width="16" height="15" rx="2"/><path d="M8 3v5m8-5v5M4 11h16"/>',
  study: '<path d="M12 6c-3-2-6-2-9-1v13c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1v13"/>',
  exercise: '<path d="m3 13 4-1 3-5 4 10 3-5h4"/>',
  practice: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9 8-4.5M12 12 4 7.5m8 4.5v9"/>',
  other: '<path d="M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 4H6a2 2 0 0 0-2 2v10"/>',
  upload: '<path d="M12 16V4m-4 4 4-4 4 4M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m3 17 5-4 4 3 4-5 5 6"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
};

const categoryNames = { study: '学习', exercise: '锻炼', practice: '实践', other: '其他' };
const statusNames = { pending: '待家长审批', approved: '待转账', rejected: '已拒绝', transferred: '待领取', received: '已领取' };
const eventNames = { pending: '提交申请', approved: '家长同意', rejected: '家长拒绝', transferred: '家长转账', received: '确认领取' };
const viewNames = { overview: '积分总览', activities: '任务记录', vocabulary: '外语积累', redemptions: '积分兑换', manage: '系统管理', records: '记录管理', account: '账号设置' };
const vocabularyUi = { html, button, empty, field, submitFooter };
const counts = new Intl.NumberFormat('zh-CN');
const shortDay = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' });
const fullDay = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
const fullTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const chinaMinute = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
}

function html(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, (character) => entities[character]);
}

const number = (value) => counts.format(value);
const yuan = (cents) => `¥${(cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const recordUi = { html, button, field, number, yuan, fullTime, empty, badge, categoryNames, statusNames, filterOptions, submitFooter };
const dateForDay = (day) => new Date(`${day}T12:00:00+08:00`);
const fragment = () => new URLSearchParams(location.hash.slice(1));
const isChild = () => state.user.role === 'child';
const isAdmin = () => state.user.role === 'admin';

async function api(path, body, prefix = apiPrefix) {
  const response = await fetch(`${prefix}${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(state.user ? { 'X-Rewards-User': state.user.id } : {}) },
    body: JSON.stringify(body),
  });
  if (!response.headers.get('content-type')?.startsWith('application/json')) {
    throw Object.assign(new Error('暂时无法连接积分服务，请稍后重试。'), { status: response.status });
  }
  const result = await response.json();
  if (result.code === 'admin_entry_required' && profile === 'admin') location.replace('/');
  if (!response.ok) throw Object.assign(new Error(result.error ?? '操作失败，请重试。'), { status: response.status });
  return result;
}

function notify(message) {
  clearTimeout(toastTimer);
  (dialog.open ? dialog : document.body).append(toast);
  toast.textContent = message;
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4500);
}

function brand() {
  return '<div class="brand"><img src="/icon.svg" width="39" height="39" alt=""><span>家庭积分</span></div>';
}

function button(label, action, { kind = 'primary', symbol, id, disabled = false } = {}) {
  return `<button type="button" class="button ${kind}" data-action="${action}"${id ? ` data-id="${id}"` : ''}${disabled ? ' disabled' : ''}>${symbol ? icon(symbol) : ''}${label}</button>`;
}

function field(label, control, hint = '') {
  return `<label class="field"><span>${label}</span>${control}${hint ? `<small>${hint}</small>` : ''}</label>`;
}

function noteField(hint = '补充说明') {
  return field('备注 <span class="optional">选填</span>', `<textarea name="note" maxlength="300" rows="3" placeholder="${hint}"></textarea>`);
}

function accountFields(creating) {
  return `${creating ? field('昵称', '<input name="name" autocomplete="nickname" maxlength="24" required placeholder="在家庭积分中显示的名字">') : ''}
    ${field('登录名', '<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="32" required placeholder="请输入登录名">', creating ? '以英文字母开头，使用 3 至 32 个字母、数字、点、横线或下划线。' : '')}
    ${field('密码', `<input name="password" type="password" autocomplete="${creating ? 'new-password' : 'current-password'}" maxlength="128" ${creating ? 'minlength="12"' : ''} required placeholder="${creating ? '至少 12 个字符' : '请输入密码'}">`)}`;
}

function entryLinks() {
  return Object.entries(entryPaths).map(([role, path]) =>
    `<a href="${path}" ${role === profile ? 'aria-current="page"' : ''}>${roleNames[role]}端</a>`).join('');
}

function appLinks() {
  return androidApp ? '<a href="rewards-app://open-link">打开邀请或兑换链接</a><a href="rewards-app://settings">连接设置</a>' : '';
}

function authScreen(problem) {
  const invite = profile !== 'admin' && fragment().get('invite');
  const mode = profile === 'admin' && state.needsSetup ? 'setup'
    : state.needsAdminUpgrade ? 'create-admin' : invite ? 'join' : 'login';
  const titles = { setup: '创建管理员账号', 'create-admin': '创建独立管理员', join: `创建${roleNames[profile]}账号`, login: `${roleNames[profile]}登录` };
  const loginDescription = { child: '记录任务积分和申请兑换。', parent: '查看待审批的兑换申请和转账进度。', admin: '管理家庭账号、积分和各项记录。' };
  const descriptions = {
    setup: '首次使用，先创建独立管理员。登录后台后可邀请子女和家长。',
    'create-admin': '为从旧版迁移的家庭创建管理员账号。原账号继续用于记分和兑换。',
    join: '使用邀请创建账号，设置自己的登录名和密码。',
    login: loginDescription[profile],
  };
  document.title = '家庭积分';
  app.innerHTML = `<main class="auth-layout">
    <section class="auth-paper">
      ${brand()}
      <div class="auth-form">
        <h1>${titles[mode]}</h1><p class="muted">${descriptions[mode]}</p>
        <form data-form="${mode}">
          ${accountFields(mode !== 'login')}
          <p class="form-error" role="alert" ${problem ? '' : 'hidden'}>${html(problem)}</p>
          <button type="submit" class="button primary">${mode === 'login' ? '登录' : '创建账号'}${icon('arrow')}</button>
        </form>
        ${mode === 'join' ? button('返回登录', 'cancel-join', { kind: 'quiet' }) : ''}
        ${mode === 'login' ? `<nav class="entry-links mobile-entries${androidApp ? ' app-entries' : ''}" aria-label="切换登录入口">${entryLinks()}</nav>` : ''}
        ${mode === 'login' && profile === 'child' && !androidApp ? `<nav class="entry-links desktop-entries" aria-label="家长端"><a href="${entryPaths.parent}">家长入口</a></nav>` : ''}
        ${profile === 'admin' ? '<a class="auth-return" href="/">返回家庭积分</a>' : button('关于软件', 'about', { kind: 'quiet', symbol: 'info' })}
        ${androidApp ? `<nav class="entry-links connection-links" aria-label="应用连接">${appLinks()}</nav>` : ''}
      </div>
    </section>
    <div class="auth-art" aria-hidden="true"><div class="token-art"><i></i><i></i><i></i><b>✦</b></div></div>
  </main>`;
}

function navEntry(view, symbol, count = 0, label = viewNames[view]) {
  return `<button type="button" class="nav-item" data-action="navigate" data-id="${view}" ${state.view === view ? 'aria-current="page"' : ''}>${icon(symbol)}<span>${label}</span>${count ? `<span class="nav-count">${count}</span>` : ''}</button>`;
}

function mobileNavigation(redemptionCount) {
  const more = ['vocabulary', 'account'].includes(state.view);
  return `<nav class="mobile-nav" aria-label="主要导航">
    ${isAdmin() ? navEntry('manage', 'settings') + navEntry('records', 'list') : `
      ${navEntry('overview', 'overview', 0, '总览')}
      ${navEntry('activities', 'list', 0, '任务')}
      ${isChild() ? `<button type="button" class="nav-item mobile-add" data-action="new-activity">${icon('plus')}<span>记一笔</span></button>` : ''}
      ${navEntry('redemptions', 'exchange', redemptionCount, '兑换')}`}
    <button type="button" class="nav-item" data-action="mobile-menu" aria-haspopup="dialog" ${more ? 'aria-current="page"' : ''}>${icon('more')}<span>更多</span></button>
  </nav>`;
}

function shell() {
  const { user, data, view } = state;
  const redemptions = data?.redemptions ?? [];
  const parentActions = redemptions.filter(({ status }) => status === 'pending' || status === 'approved').length;
  const childActions = redemptions.filter(({ status }) => status === 'transferred').length;
  const redemptionCount = isChild() ? childActions : parentActions;
  const showActions = isChild() && ['overview', 'activities', 'redemptions'].includes(view);
  const date = data ? fullDay.format(dateForDay(data.today)) : '';
  const childPicker = user.role === 'parent' && data.children.length > 1
    ? `<label class="child-picker"><span>查看子女</span><select id="child-picker">${data.children.map(({ id, name, archived }) => `<option value="${id}" ${id === data.child?.id ? 'selected' : ''}>${html(name)}${archived ? '（已删除账号）' : ''}</option>`).join('')}</select></label>`
    : '';
  const screens = {
    overview, activities: activityScreen, redemptions: redemptionScreen, manage: managementScreen, account: accountScreen,
    records: () => recordsScreen(state.records, state.recordTab, state.recordLimit, recordUi),
    vocabulary: () => state.vocabulary ? vocabularyScreen(state.vocabulary, state.vocabView, vocabularyUi) : '<p class="muted">正在加载单词卡…</p>',
  };
  document.title = `${viewNames[view]} · 家庭积分`;
  app.innerHTML = `<div class="workspace">
    <aside class="sidebar">
      ${brand()}
      <span class="mobile-role">${roleNames[user.role]} · ${html(user.name)}</span>
      <nav class="main-nav" aria-label="主要导航">
        ${isAdmin() ? '' : `${navEntry('overview', 'overview')}${navEntry('activities', 'list')}${isChild() ? navEntry('vocabulary', 'study') + '<a class="nav-item reading-link" href="/reading/">' + icon('study') + '<span>阅读书房</span></a>' : ''}${navEntry('redemptions', 'exchange', redemptionCount)}`}
        ${isAdmin() ? navEntry('manage', 'settings') : aboutLink()}
        ${isAdmin() ? navEntry('records', 'list') : ''}
      </nav>
      <div class="sidebar-foot">
        <button class="profile" type="button" data-action="navigate" data-id="account" ${view === 'account' ? 'aria-current="page"' : ''} aria-label="账号设置">
          <span class="avatar">${html([...user.name][0])}</span><span class="profile-label"><strong>${html(user.name)}</strong><small>${roleNames[user.role]}</small></span>
        </button>
        <button class="icon-button" type="button" data-action="logout" title="退出登录" aria-label="退出登录">${icon('logout')}</button>
      </div>
    </aside>
    <main class="page">
      <header class="page-header">
        <div>${date ? `<p class="date-label">${icon('calendar')}${date}</p>` : ''}<h1>${viewNames[view]}</h1></div>
        ${view === 'vocabulary' ? button('记生词', 'vocab-new', { symbol: 'plus' }) : showActions ? `<div class="page-actions">${view !== 'activities' ? button('申请兑换', 'new-redemption', { kind: view === 'redemptions' ? 'primary' : 'secondary', symbol: 'exchange' }) : ''}${view !== 'redemptions' ? button('记一笔', 'new-activity', { symbol: 'plus' }) : ''}</div>` : childPicker}
      </header>
      ${screens[view]()}
    </main>
    ${mobileNavigation(redemptionCount)}
  </div>`;
}

function balanceCard() {
  const { balance, rateCents, child } = state.data;
  return `<section class="balance-card" aria-label="可用积分">
    <div class="balance-content">
      <span class="balance-label">${isChild() ? '可用积分' : `${html(child?.name ?? '子女')}的可用积分`}</span>
      <div class="balance-number">${number(balance.available)} <span>分</span></div>
      <div class="balance-rate">1 积分 = ${yuan(rateCents)}</div>
    </div>
    <div class="token-art" aria-hidden="true"><i></i><i></i><i></i><b>✦</b></div>
  </section>`;
}

function stat(label, value, symbol, color) {
  return `<div class="stat"><span class="stat-icon ${color}">${icon(symbol)}</span><div><p>${label}</p><strong>${number(value)} <small>分</small></strong></div></div>`;
}

function overview() {
  const { data } = state;
  return `<div class="summary">
    ${balanceCard()}
    <div class="stat-panel" aria-label="积分统计">${stat('今日获得', data.todayPoints, 'up', 'mint')}${stat('兑换处理中', data.balance.held, 'clock', 'sand')}${stat('已兑换', data.balance.spent, 'check', 'mist')}</div>
  </div>
  <div class="overview-panels">
    <section class="panel">
      <header class="panel-header"><h2>近期任务</h2>${button('全部记录', 'navigate', { kind: 'quiet', symbol: 'arrow', id: 'activities' })}</header>
      ${data.activities.length ? activityTable(data.activities.slice(0, 5)) : empty('list', '还没有任务记录', '完成学习、锻炼或实践后，可以记录获得的积分。', isChild() ? button('添加任务', 'new-activity', { kind: 'quiet', symbol: 'plus' }) : '')}
    </section>
    <section class="panel">
      <header class="panel-header"><h2>兑换进度</h2>${button('全部申请', 'navigate', { kind: 'quiet', symbol: 'arrow', id: 'redemptions' })}</header>
      ${data.redemptions.length ? `<ul class="redemption-list">${data.redemptions.slice(0, 4).map(redemptionRow).join('')}</ul>` : `${workflow()}${empty('exchange', '还没有兑换申请', isChild() ? '有积分后可发起申请，并把通知发给家长。' : '收到兑换申请后，可在这里审批。')}`}
    </section>
  </div>`;
}

function empty(symbol, title, detail, control = '') {
  return `<div class="empty"><span class="empty-icon">${icon(symbol)}</span><strong>${title}</strong><p>${detail}</p>${control}</div>`;
}

function workflow() {
  return '<ol class="workflow" aria-label="兑换流程"><li>提交申请</li><li>家长审批</li><li>登记转账</li><li>确认领取</li></ol>';
}

function activityTable(rows, showYear = false) {
  const activityRow = (row) => {
    const category = row.otherLabel || categoryNames[row.category];
    const datetime = row.completionTime ? `${row.day}T${row.completionTime}+08:00` : row.day;
    return `<tr><td><div class="activity-name">
      <span class="category-icon ${row.category}">${icon(row.category)}</span><div><strong>${html(row.title)}</strong>
      ${row.note ? `<small>${html(row.note)}</small>` : ''}
      ${row.filename ? `<a class="proof-link" href="${apiPrefix}/api/activities/${row.id}/file" download>下载 ${html(row.filename)}</a>` : ''}
    </div></div></td>
    <td><span class="tag ${row.category}">${html(category)}</span></td>
    <td class="activity-date"><time datetime="${datetime}" title="${row.day}">${showYear ? row.day : shortDay.format(dateForDay(row.day))}${row.completionTime ? ` <span class="activity-minute">${row.completionTime}</span>` : ''}</time></td>
    <td class="points">+${number(row.points)}</td></tr>`;
  };
  return `<table class="activity-table"><thead><tr><th scope="col">任务</th><th scope="col">类别</th><th scope="col">日期</th><th scope="col">积分</th></tr></thead><tbody>
    ${rows.map(activityRow).join('')}
  </tbody></table>`;
}

function filterOptions(values, selected) {
  return Object.entries(values).map(([value, label]) => `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`).join('');
}

function activityScreen() {
  const rows = state.data.activities.filter((row) => !state.category || row.category === state.category);
  const adjustments = (state.data.changes ?? []).filter(({ kind }) => kind === 'points');
  return `<div class="record-workspace"><section class="panel">
    <header class="panel-header"><p class="record-count">${number(rows.length)} 条记录</p><select id="activity-filter" aria-label="筛选任务类别">${filterOptions({ '': '全部类别', ...categoryNames }, state.category)}</select></header>
    ${rows.length ? activityTable(rows.slice(0, state.limit), true) : empty('list', '暂无任务记录', '该类别下还没有记录。')}
    ${rows.length > state.limit ? `<div class="load-more">${button('加载更多', 'more', { kind: 'secondary' })}</div>` : ''}
  </section>${adjustments.length ? `<section class="panel"><header class="panel-header"><h2>积分调整</h2></header>
    <ul class="record-list">${adjustments.slice(0, state.limit).map(({ pointsDelta, actor, createdAt, reason }) => `<li class="record-row">
      <div><strong>${pointsDelta > 0 ? '+' : ''}${number(pointsDelta)} 分</strong>
        <small>${html(actor)} · ${fullTime.format(new Date(createdAt))}</small>${reason ? `<p>${html(reason)}</p>` : ''}
      </div></li>`).join('')}</ul>
    ${adjustments.length > state.limit ? `<div class="load-more">${button('加载更多调整', 'more', { kind: 'secondary' })}</div>` : ''}
  </section>` : ''}</div>`;
}

function badge(status) {
  return `<span class="status ${status}"><span></span>${statusNames[status]}</span>`;
}

function redemptionRow(item) {
  return `<li><button type="button" class="redemption-row" data-action="detail" data-id="${item.id}">
    <span class="redemption-value"><strong>${yuan(item.amountCents)}</strong><small>${number(item.points)} 分 · ${shortDay.format(new Date(item.createdAt))}</small></span>
    ${badge(item.status)}${icon('chevron')}
  </button></li>`;
}

function redemptionScreen() {
  const rows = state.data.redemptions.filter((row) => !state.status || row.status === state.status);
  return `<section class="panel">
    <header class="panel-header"><p class="record-count">${number(rows.length)} 笔申请</p><select id="status-filter" aria-label="筛选兑换状态">${filterOptions({ '': '全部状态', ...statusNames }, state.status)}</select></header>
    ${rows.length ? `<ul class="redemption-list full">${rows.slice(0, state.limit).map(redemptionRow).join('')}</ul>` : `${workflow()}${empty('exchange', '暂无兑换申请', isChild() ? '申请提交后，可复制通知文字发给家长。' : '子女提交的兑换申请会出现在这里。')}`}
    ${rows.length > state.limit ? `<div class="load-more">${button('加载更多', 'more', { kind: 'secondary' })}</div>` : ''}
  </section>`;
}

function familyPanel(role, accounts) {
  const invitation = state.family.invitations[role];
  return `<section class="panel settings-panel">
    <div class="account-heading"><h2>${roleNames[role]}账号</h2>${button('新建账号', 'create-user', { kind: 'secondary', symbol: 'plus', id: role })}</div>
    ${accounts.length ? `<ul class="family-list">${accounts.map(({ id, name, username }) => `<li>
      <div class="managed-account">${icon('user')}<div><strong>${html(name)}</strong><small>${html(username)}</small></div></div>
      <div class="account-controls">${button('改昵称', 'rename-user', { kind: 'quiet', id })}${button('删除', 'delete-user', { kind: 'danger-outline', id })}</div>
    </li>`).join('')}</ul>` : `<p class="muted">暂未创建${roleNames[role]}账号。</p>`}
    <div class="family-controls">${button(invitation ? '生成新链接' : '生成邀请链接', 'invite', { kind: 'quiet', id: role })}${invitation ? button('撤销当前邀请', 'revoke', { kind: 'quiet', id: invitation.id }) : ''}</div>
    ${invitation ? `<small class="muted">当前邀请有效至 ${fullTime.format(invitation.expiresAt)}。生成新链接会作废当前链接。</small>` : ''}
  </section>`;
}

function managementScreen() {
  const { children, parents, vocabularyRules } = state.family;
  return `<div class="settings-grid">
    <section class="panel settings-panel"><h2>兑换比例</h2><p class="muted">已有申请按提交时的比例结算。</p>
      <form data-form="rate">
        ${field('每 1 积分对应的人民币金额（元）', `<input name="rate" inputmode="decimal" value="${(state.family.rateCents / 100).toFixed(2)}" required maxlength="6">`, '可设置 0.01 至 100.00 元，最多两位小数。')}
        <p class="form-error" role="alert" hidden></p><button type="submit" class="button primary">保存比例</button>
      </form>
    </section>
    <section class="panel settings-panel"><h2>外语学习积分</h2><p class="muted">新规则用于之后的记录。</p>
      <form data-form="vocab-rules">
        ${field('首门外语积分', `<input type="number" name="newLanguagePoints" min="0" max="100" step="1" value="${vocabularyRules.newLanguagePoints}" required>`, '之后每多学一门，该门积分加 1。设为 0 可关闭新学计分。')}
        ${field('复习每个词条', `<input type="number" name="reviewPoints" min="0" max="100" step="1" value="${vocabularyRules.reviewPoints}" required>`)}
        <p class="form-error" role="alert" hidden></p><button type="submit" class="button primary">保存外语积分规则</button>
      </form>
    </section>
    ${familyPanel('child', children)}
    ${familyPanel('parent', parents)}
  </div>`;
}

function accountScreen() {
  return `<div class="settings-grid">
    <section class="panel settings-panel"><h2>修改密码</h2><p class="muted">登录名 ${html(state.user.username)}</p>
      <form data-form="password">
        ${field('当前密码', '<input type="password" name="current" autocomplete="current-password" required maxlength="128">')}
        ${field('新密码', '<input type="password" name="password" autocomplete="new-password" required minlength="12" maxlength="128" placeholder="至少 12 个字符">')}
        <p class="form-error" role="alert" hidden></p><button type="submit" class="button primary">更新密码</button>
      </form>
    </section>
    ${isAdmin() ? `<section class="panel settings-panel"><h2>管理员昵称</h2><p class="muted">${html(state.user.name)}</p>${button('改昵称', 'rename-user', { kind: 'secondary', id: state.user.id })}</section>` : ''}
    ${androidApp ? `<section class="panel settings-panel app-account"><h2>应用设置</h2><nav class="entry-links" aria-label="切换登录入口">${entryLinks()}</nav><nav class="entry-links connection-links" aria-label="应用连接">${appLinks()}</nav></section>` : ''}
  </div>`;
}

function managedUser(id) {
  if (id === state.user.id) return state.user;
  const { children, parents } = state.family;
  return [...children, ...parents].find((user) => user.id === id);
}

function releasePreview() {
  if (uploadPreview) URL.revokeObjectURL(uploadPreview);
  uploadPreview = undefined;
}

function openDialog(title, body) {
  releasePreview();
  dialogContent.innerHTML = `<div class="dialog-top"><h2 id="dialog-title" tabindex="-1">${title}</h2><button type="button" class="icon-button" data-action="close" aria-label="关闭">${icon('close')}</button></div>${body}`;
  if (!dialog.open) dialog.showModal();
  dialogContent.querySelector('#dialog-title').focus();
}

function aboutLink() {
  return `<button class="nav-item" type="button" data-action="about">${icon('info')}<span>关于软件</span></button>`;
}

function showAbout() {
  versionTaps = 0;
  const version = androidVersion?.[1];
  openDialog('关于软件', `<div class="about-app">${brand()}<p class="muted">记录家庭任务、阅读和积分兑换。</p></div>
    <dl class="about-details">
      <div><dt>${version ? '安卓版本号' : '网页版本号'}</dt>
        <dd><button type="button" class="button quiet" data-action="about-version" aria-label="版本号">${html(version ?? '正在读取…')}</button></dd></div>
      ${version ? `<div><dt>版本编号</dt><dd>${androidVersion[2]}</dd></div>` : ''}
    </dl>`);
  if (!version) {
    const control = dialogContent.querySelector('[data-action="about-version"]');
    void api('/api/about', undefined, '').then(({ version }) => { control.textContent = version; })
      .catch(() => { control.textContent = '暂时无法读取'; });
  }
}

function submitFooter(label, kind = 'primary') {
  return `<p class="form-error" role="alert" hidden></p><div class="dialog-actions">${button('取消', 'close', { kind: 'secondary' })}<button class="button ${kind}" type="submit">${label}</button></div>`;
}

function uploadField(label) {
  return `<div class="upload-field">${field(label, '<input type="file" name="screenshot" accept="image/png,image/jpeg,image/webp" required>', 'PNG、JPEG 或 WebP，最大 5 MB。上传前请遮挡账号、二维码等敏感信息。')}<div class="upload-preview" hidden><img alt="所选截图预览"></div></div>`;
}

function activityForm() {
  openDialog('记一笔任务', `<div class="task-presets">${button('学习外语', 'vocab-new', { kind: 'secondary', symbol: 'study' })}</div>
    <form data-form="activity" data-id="${createId()}">
    ${field('任务名称', '<input name="title" required maxlength="80" placeholder="例如阅读 30 分钟">')}
    <div class="field-row">${field('类别', `<select name="category">${filterOptions(categoryNames, 'study')}</select>`)}${field('获得积分', '<input name="points" type="number" min="1" max="10000" step="1" required placeholder="输入整数">')}</div>
    <div data-other-label hidden>${field('自定义类别 <span class="optional">选填</span>', '<input name="otherLabel" maxlength="40" placeholder="留空时显示为其他" disabled>')}</div>
    <div class="field-row">${field('完成日期', `<input name="day" type="date" max="${state.data.today}" value="${state.data.today}" required>`)}${field('完成时间', `<input name="completionTime" type="time" step="60" value="${chinaMinute.format()}" required>`)}</div>
    ${field('任务附件 <span class="optional">选填</span>', '<input type="file" name="file">', '每笔任务可附一个文件，最大 10 MB。')}
    ${noteField()}
    ${submitFooter('保存任务')}
  </form>`);
}

async function openVocabularyCard(id) {
  state.vocabulary = await api('/api/vocabulary');
  const card = state.vocabulary.cards.find((entry) => entry.id === id);
  if (id && !card) throw new Error('找不到这张单词卡。');
  openDialog(card ? '编辑单词卡' : '记生词', vocabularyForm(state.vocabulary, card, state.vocabPreferences, vocabularyUi));
  wireVocabularyForm(dialogContent.querySelector('form'), state.vocabulary, api, card?.learnedCount);
}

function updateReviewBar() {
  const form = app.querySelector('[data-form="vocab-review"]');
  if (!form) return;
  const count = state.vocabView.selected.size;
  form.querySelector('button[type="submit"]').disabled = count === 0 || form.dataset.saving === 'true';
  form.querySelector('[data-review-count]').textContent = `已选 ${count} 张 · ${count * Number(form.elements.pointsPerWord.value)} 分`;
}

function updateVocabularyResults() {
  const results = app.querySelector('#vocab-results');
  if (results) results.innerHTML = vocabularyResults(state.vocabulary, state.vocabView, vocabularyUi);
  updateReviewBar();
}

function redemptionForm() {
  const { balance, rateCents } = state.data;
  if (balance.available <= 0) {
    openDialog('申请兑换', `<p class="muted">当前可用积分为 0 分。记录已完成的任务后，就可以申请兑换。</p><div class="dialog-actions">${button('记一笔', 'new-activity', { symbol: 'plus' })}</div>`);
    return;
  }
  openDialog('申请兑换', `<form data-form="redemption" data-id="${createId()}" data-rate="${rateCents}">
    <p class="muted">可用 <strong data-available>${number(balance.available)}</strong> 分 · <span data-rate-text>1 积分 = ${yuan(rateCents)}</span></p>
    ${field('兑换积分', `<input name="points" type="number" min="1" max="${Math.min(balance.available, 100000000)}" step="1" required placeholder="输入要兑换的积分">`)}
    <div class="amount-preview"><span>预计兑换金额</span><output id="amount-preview" aria-live="polite">${yuan(0)}</output></div>
    ${uploadField('申请截图')}
    ${noteField('给家长的说明')}
    ${submitFooter('提交申请')}
  </form>`);
}

function updateEstimate(form) {
  const points = Number(form.elements.points.value);
  const valid = Number.isInteger(points) && points >= 1 && points <= Number(form.elements.points.max);
  form.querySelector('output').textContent = yuan(valid ? points * Number(form.dataset.rate) : 0);
}

function detail(id) {
  const item = (isAdmin() ? state.records : state.data)?.redemptions.find((entry) => entry.id === id);
  if (!item) return notify('未找到这笔兑换申请。');

  const statuses = item.status === 'rejected' ? ['pending', 'rejected'] : ['pending', 'approved', 'transferred', 'received'];
  const steps = statuses.map((status, index) => {
    const event = item.events.find((entry) => entry.status === status && (status === 'pending' || entry.revision === item.revision));
    const label = status === 'approved' && !event ? '家长审批' : eventNames[status];
    const screenshot = event?.evidenceId && `${apiPrefix}/api/evidence/${event.evidenceId}`;
    const proof = !screenshot ? '' : androidApp
      ? `<details class="evidence-preview"><summary>查看截图</summary><img src="${screenshot}" alt="${label}的截图" loading="lazy"></details>`
      : `<a class="proof-link" href="${screenshot}" target="_blank" rel="noopener">${icon('image')}查看截图</a>`;
    return `<li class="${event ? `done ${status}` : ''}"><span class="step-dot">${event && status !== 'rejected' ? icon('check') : index + 1}</span><div>
      <strong>${label}</strong>
      ${event ? `<small>${html(event.actor)} · ${fullTime.format(new Date(event.createdAt))}</small>${event.note ? `<p>${html(event.note)}</p>` : ''}${proof}` : ''}
    </div></li>`;
  }).join('');

  const controls = [];
  if (state.user.role === 'parent' && item.status === 'pending') {
    controls.push(button('拒绝', 'reject', { kind: 'danger-outline', id }), button('同意申请', 'approve', { id }));
  }
  if (state.user.role === 'parent' && item.status === 'approved') controls.push(button('登记转账', 'transfer', { id }));
  if (isChild() && item.status === 'transferred') controls.push(button('确认领取', 'receive', { id }));
  if (isChild() && item.status === 'pending') controls.push(button('复制通知文字', 'share', { kind: 'secondary', symbol: 'copy', id }));
  const priorApprovals = item.events.filter((event) => event.status === 'approved' && event.revision < item.revision);
  const changes = item.amendments ?? [];
  const history = changes.length ? `<section class="redemption-history">
    <h3>兑换金额变更</h3>
    <ul>${changes.map(({ actor, createdAt, before, after, reason }) => `<li>
      <strong>${number(before.points)} 分（${yuan(before.amountCents)}）→ ${number(after.points)} 分（${yuan(after.amountCents)}）</strong>
      <small>${html(actor)} · ${fullTime.format(new Date(createdAt))}</small>
      ${reason ? `<p>${html(reason)}</p>` : ''}
    </li>`).join('')}</ul>
    ${priorApprovals.length ? `<details><summary>此前的审批</summary><ul>${priorApprovals.map(({ actor, createdAt, note }) => `<li>
      <small>${html(actor)} · ${fullTime.format(new Date(createdAt))}</small>${note ? `<p>${html(note)}</p>` : ''}
    </li>`).join('')}</ul></details>` : ''}
    </section>` : '';

  openDialog('兑换详情', `<div class="detail-summary"><div><strong>${yuan(item.amountCents)}</strong><small>${number(item.points)} 分 · 1 积分 = ${yuan(item.rateCents)}</small></div>${badge(item.status)}</div>
    <ol class="timeline">${steps}</ol>${history}${controls.length ? `<div class="dialog-actions">${controls.join('')}</div>` : ''}`);
}

function decisionForm(action, id) {
  const item = state.data?.redemptions.find((entry) => entry.id === id);
  if (!item) return notify('请重新打开这笔兑换。');
  const labels = { approve: '同意申请', reject: '拒绝申请', transfer: '登记转账', receive: '确认领取' };
  const instructions = {
    approve: '同意后，请手动完成转账，再回来登记转账截图。',
    reject: '拒绝后，本次申请占用的积分会退回可用余额。',
    transfer: '完成手动转账后，请留存转账截图。',
    receive: '确认已收到款项后，请上传领取截图。',
  };
  const upload = action === 'transfer' ? uploadField('转账截图') : action === 'receive' ? uploadField('领取截图') : '';
  openDialog(labels[action], `<form data-form="decision" data-operation="${action}" data-id="${id}" data-revision="${item.revision}">
    <p class="muted">本次兑换 ${number(item.points)} 分 · ${yuan(item.amountCents)}</p><p class="muted">${instructions[action]}</p>
    ${upload}${noteField('填写简短备注')}${submitFooter(labels[action], action === 'reject' ? 'danger' : 'primary')}
  </form>`);
}

function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(new Error('无法读取文件，请重新选择。'));
    reader.readAsDataURL(file);
  });
}

function encodeScreenshot(form) {
  const file = form.elements.screenshot.files[0];
  if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('请选择 PNG、JPEG 或 WebP 截图。');
  if (file.size > 5 * 1024 * 1024) throw new Error('截图大小须在 5 MB 以内。');
  return readFileBase64(file);
}

async function refresh(force = true, exchangeId) {
  const version = ++refreshVersion;
  const query = new URLSearchParams();
  if (profile === 'parent' && exchangeId) query.set('exchange', exchangeId);
  else if (profile === 'parent' && state.childId) query.set('child', state.childId);
  const dashboard = query.size ? `/api/dashboard?${query}` : '/api/dashboard';
  const recordsPath = state.recordChildId ? `/api/records?child=${encodeURIComponent(state.recordChildId)}` : '/api/records';
  const [data, family, words, records] = await Promise.all([
    isAdmin() ? null : api(dashboard),
    isAdmin() ? api('/api/family') : null,
    isChild() && state.view === 'vocabulary' ? api('/api/vocabulary') : null,
    isAdmin() && state.view === 'records' ? api(recordsPath) : null,
  ]);
  if (version !== refreshVersion || !state.user) return;
  const changed = JSON.stringify(data) !== JSON.stringify(state.data) || JSON.stringify(family) !== JSON.stringify(state.family);
  state.data = data;
  state.childId = data?.child?.id ?? null;
  state.family = family;
  if (records) {
    state.records = records;
    state.recordChildId = records.child?.id ?? null;
  }
  if (words) {
    state.vocabulary = words;
    const eligible = new Set(words.cards.filter((card) => card.lastReviewDay !== words.day && card.terms.some(({ learned }) => learned)).map(({ id }) => id));
    for (const id of state.vocabView.selected) if (!eligible.has(id)) state.vocabView.selected.delete(id);
  }
  if (force || (changed && !dialog.open && !['manage', 'account'].includes(state.view))) shell();
}

async function enter(user) {
  state.user = user;
  state.vocabulary = null;
  state.vocabView = resetVocabularyState();
  state.vocabPreferences = null;
  state.records = null;
  state.recordChildId = null;
  state.recordTab = 'tasks';
  state.recordLimit = 30;
  state.needsSetup = false;
  state.view = isAdmin() ? 'manage' : 'overview';
  const id = fragment().get('exchange');
  await refresh(true, id && /^[a-f0-9-]{36}$/.test(id) ? id : undefined);
  if (id && !isAdmin()) {
    state.view = 'redemptions';
    shell();
    detail(id);
  }
}

function clearHash() {
  history.replaceState(null, '', location.pathname);
}

async function load() {
  if (location.pathname === '/' && (fragment().has('invite') || fragment().has('exchange'))) {
    location.replace(`/parent/${location.hash}`);
    return;
  }
  try {
    const { user, needsSetup, needsAdminUpgrade } = await api('/api/session');
    state.user = user;
    state.needsSetup = needsSetup;
    state.needsAdminUpgrade = needsAdminUpgrade;
    if (user && (profile === 'admin' || !fragment().has('invite'))) await enter(user);
    else authScreen();
  } catch {
    app.innerHTML = `<main class="loading"><p>未能连接到家庭积分。</p>${button('重试', 'retry')}${androidApp ? '<a href="rewards-app://settings">连接设置</a>' : ''}</main>`;
  }
}

async function copy(value, title) {
  try {
    await navigator.clipboard.writeText(value);
    notify('已复制。');
  } catch {
    openDialog(title, `<label class="field"><span>选中文字后复制</span><textarea readonly rows="3">${html(value)}</textarea></label>`);
    dialogContent.querySelector('textarea').select();
  }
}

const clickActions = {
  retry: load,
  about: showAbout,
  'about-version'() {
    versionTaps += 1;
    if (versionTaps !== 5) return;
    openDialog('验证管理入口', `<form data-form="admin-entry">
      ${field('管理入口密码', '<input type="password" name="password" autocomplete="off" maxlength="128" required placeholder="请输入管理入口密码">')}
      ${submitFooter('验证并继续')}
    </form>`);
    dialogContent.querySelector('input').focus();
  },
  async navigate(view) {
    if (!Object.hasOwn(viewNames, view) || (['manage', 'records'].includes(view) && !isAdmin())
        || (view === 'vocabulary' && !isChild())) return;
    if (dialog.open) dialog.close();
    state.view = view;
    state.limit = 30;
    if ((isAdmin() && ['manage', 'records'].includes(view)) || view === 'vocabulary') await refresh();
    else shell();
    window.scrollTo(0, 0);
    app.querySelector('.page h1').setAttribute('tabindex', '-1');
    app.querySelector('.page h1').focus({ preventScroll: true });
  },
  more() { state.limit += 30; shell(); },
  close() { dialog.close(); },
  'mobile-menu'() {
    openDialog('更多', `<div class="mobile-menu">
      ${isChild() ? `${navEntry('vocabulary', 'study')}<a class="nav-item reading-link" href="/reading/">${icon('study')}<span>阅读书房</span></a>` : ''}
      ${navEntry('account', 'user')}
      ${aboutLink()}
      <nav class="entry-links" aria-label="切换登录入口">${entryLinks()}</nav>
      ${androidApp ? `<nav class="entry-links connection-links" aria-label="应用连接">${appLinks()}</nav>` : ''}
      <button type="button" class="nav-item" data-action="logout">${icon('logout')}<span>退出登录</span></button>
    </div>`);
  },
  'new-activity': activityForm,
  'record-tab'(tab) {
    state.recordTab = tab;
    state.recordLimit = 30;
    shell();
    app.querySelector(`[data-action="record-tab"][data-id="${tab}"]`)?.focus();
  },
  'record-more'() { state.recordLimit += 30; shell(); },
  'record-points'() { openDialog('调整积分', recordPointForm(state.records, recordUi)); },
  'record-task'(id) {
    const task = state.records.activities.find((entry) => entry.id === id);
    if (task) openDialog('编辑任务', recordTaskForm(state.records, task, recordUi));
  },
  'record-word'(id) {
    const { child, vocabulary } = state.records;
    const card = vocabulary.cards.find((entry) => entry.id === id);
    if (!card) return;
    openDialog('编辑词卡', vocabularyForm(vocabulary, card, null, vocabularyUi, {
      childId: child.id, reasonField: changeReason(recordUi),
    }));
    wireVocabularyForm(dialogContent.querySelector('form'), vocabulary, api);
  },
  'record-redemption'(id) {
    const item = state.records.redemptions.find((entry) => entry.id === id);
    if (item) openDialog('改兑换积分', recordRedemptionForm(state.records, item, recordUi));
  },
  'vocab-new'() { return openVocabularyCard(); },
  'vocab-edit': openVocabularyCard,
  'vocab-mode'(mode) {
    state.vocabView.mode = mode;
    state.vocabView.limit = 30;
    shell();
    app.querySelector(`[data-action="vocab-mode"][data-id="${mode}"]`)?.focus();
  },
  'vocab-more'() {
    state.vocabView.limit += 30;
    updateVocabularyResults();
  },
  'vocab-select-visible'() {
    const selected = state.vocabView.selected;
    for (const { id } of reviewChoices(state.vocabulary, state.vocabView)) {
      if (selected.size === 100) break;
      selected.add(id);
    }
    updateVocabularyResults();
  },
  'vocab-clear-selection'() {
    state.vocabView.selected.clear();
    updateVocabularyResults();
  },
  'new-redemption': redemptionForm,
  detail,
  approve(id) { decisionForm('approve', id); },
  reject(id) { decisionForm('reject', id); },
  transfer(id) { decisionForm('transfer', id); },
  receive(id) { decisionForm('receive', id); },
  share(id) { return copy(`有一笔积分兑换申请等待审批。打开家庭积分查看\n${location.origin}${entryPaths.parent}#exchange=${id}`, '通知家长'); },
  async invite(role) {
    const { token, expiresAt } = await api('/api/family/invite', { role });
    const invitePath = role === 'child' ? '/child/' : entryPaths.parent;
    const url = `${location.origin}${invitePath}#invite=${token}`;
    await refresh();
    openDialog(`${roleNames[role]}邀请链接`, `<p class="muted">链接可使用一次，有效至 ${fullTime.format(expiresAt)}。${location.protocol === 'http:' ? '当前链接可在本机打开。' : ''}</p>
      <label class="field"><span>邀请链接</span><input id="invite-link" readonly value="${html(url)}" aria-label="邀请链接"></label>
      <div class="dialog-actions">${button('复制链接', 'copy-invite', { symbol: 'copy' })}</div>`);
  },
  'copy-invite'() { return copy(dialogContent.querySelector('#invite-link').value, '账号邀请链接'); },
  async revoke(id) { await api('/api/family/revoke', { id }); await refresh(); notify('已撤销邀请。'); },
  'create-user'(role) {
    openDialog(`新建${roleNames[role]}账号`, `<form data-form="create-user" data-role="${role}">${accountFields(true)}${submitFooter('创建账号')}</form>`);
  },
  'rename-user'(id) {
    const user = managedUser(id);
    if (!user) return;
    openDialog('修改昵称', `<form data-form="rename-user" data-id="${id}">
      ${field('昵称', `<input name="name" value="${html(user.name)}" maxlength="24" required>`)}
      ${submitFooter('保存昵称')}
    </form>`);
  },
  'delete-user'(id) {
    const user = managedUser(id);
    if (!user) return;
    openDialog('删除账号', `<form data-form="delete-user" data-id="${id}">
      <p class="muted">删除「${html(user.name)}」后，该账号会退出登录，已有任务和兑换会留在历史里。</p>
      ${submitFooter('确认删除', 'danger')}
    </form>`);
  },
  async logout() {
    await api('/api/logout', {});
    if (profile === 'admin') {
      location.replace('/');
      return;
    }
    if (dialog.open) dialog.close();
    state.user = null;
    state.data = null;
    state.family = null;
    state.vocabulary = null;
    state.vocabView = resetVocabularyState();
    state.vocabPreferences = null;
    state.records = null;
    state.childId = null;
    clearHash();
    authScreen();
  },
  'cancel-join'() { clearHash(); return load(); },
};

document.addEventListener('click', async (event) => {
  const control = event.target.closest('button[data-action]');
  if (!control || !Object.hasOwn(clickActions, control.dataset.action)) return;
  control.disabled = true;
  try {
    await clickActions[control.dataset.action](control.dataset.id);
  } catch (error) {
    notify(error.status ? error.message : '操作暂时无法完成，请重试。');
  } finally {
    control.disabled = false;
  }
});

function setFormError(form, message) {
  const container = form.querySelector('.form-error');
  container.textContent = message;
  container.hidden = !message;
}

async function saveRecordEdit(form, kind, values, message) {
  const { id, child, target, cardId } = form.dataset;
  await api(`/api/records/${kind}`, { ...values, id, childId: child, targetId: target ?? cardId });
  dialog.close();
  await refresh();
  notify(message);
}

const submitActions = {
  async 'admin-entry'(form, { password }) {
    await api('/api/admin-entry', { password }, '');
    if (!dialog.open || !form.isConnected) return;
    form.reset();
    dialog.close();
    location.assign('/admin/');
  },
  'record-points'(form, values) {
    return saveRecordEdit(form, 'points', { delta: Number(values.points) * (values.direction === 'subtract' ? -1 : 1), reason: values.reason }, '积分已调整。');
  },
  'record-task'(form, values) {
    return saveRecordEdit(form, 'tasks', {
      ...values, points: Number(values.points), expectedPoints: Number(form.dataset.points),
      completionTime: values.completionTime || null,
    }, '任务修改已保存。');
  },
  'record-word'(form, values) {
    const { primaryLanguage, terms } = getVocabularyValues(form);
    return saveRecordEdit(form, 'vocabulary', {
      primaryLanguage, terms, updatedAt: form.dataset.updatedAt, reason: values.reason,
    }, '词卡修改已保存。');
  },
  'record-redemption'(form, values) {
    return saveRecordEdit(form, 'redemptions', {
      points: Number(values.points), revision: Number(form.dataset.revision), reason: values.reason,
    }, '兑换积分已更新，等待家长审批。');
  },
  async activity(form, values) {
    const { file, ...fields } = values;
    if (file?.size > 10 * 1024 * 1024) throw new Error('任务附件大小须在 10 MB 以内。');
    const attachment = file?.name ? { filename: file.name, base64: await readFileBase64(file) } : undefined;
    await api('/api/activities', { ...fields, file: attachment, id: form.dataset.id, points: Number(values.points) });
    dialog.close();
    await refresh();
    notify('任务已保存，积分已增加。');
  },
  async 'vocab-card'(form) {
    const { languages, terms, primaryLanguage } = getVocabularyValues(form);
    const result = await api('/api/vocabulary/cards', {
      id: form.dataset.id, cardId: form.dataset.cardId, terms, primaryLanguage,
    });
    if (!form.dataset.cardId) state.vocabPreferences = { languages, primaryLanguage };
    dialog.close();
    state.view = 'vocabulary';
    state.vocabView.mode = 'learn';
    state.vocabView.search = '';
    state.vocabView.language = '';
    await refresh();
    notify(result.points ? `单词卡已保存，+${result.points} 分。` : '单词卡已保存，本次积分为 0 分。');
  },
  async 'vocab-review'(form) {
    const result = await api('/api/vocabulary/reviews', {
      id: form.dataset.id, cardIds: [...state.vocabView.selected], pointsPerWord: state.vocabView.reviewPoints ?? undefined,
    });
    state.vocabView.selected.clear();
    state.vocabView.reviewPoints = null;
    await refresh();
    notify(result.count ? `已复习 ${result.count} 张单词卡，+${result.points} 分。` : '所选单词卡今天已复习。');
  },
  async 'vocab-rules'(form, values) {
    await api('/api/family/vocabulary-rules', {
      newLanguagePoints: Number(values.newLanguagePoints), reviewPoints: Number(values.reviewPoints),
    });
    await refresh();
    notify('外语积分规则已保存。');
  },
  async redemption(form, values) {
    const { id } = await api('/api/redemptions', {
      id: form.dataset.id, rateCents: Number(form.dataset.rate), points: Number(values.points),
      note: values.note, screenshot: await encodeScreenshot(form),
    });
    await refresh();
    detail(id);
    notify('申请已提交，可复制通知给家长。');
  },
  async decision(form, values) {
    const { id, operation } = form.dataset;
    await api(`/api/redemptions/${id}/${operation}`, {
      note: values.note,
      revision: Number(form.dataset.revision),
      screenshot: form.elements.screenshot ? await encodeScreenshot(form) : undefined,
    });
    await refresh();
    detail(id);
    notify('兑换进度已更新。');
  },
  async rate(form, values) {
    const input = values.rate.trim();
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(input)) throw new Error('请输入 0.01 至 100.00 元，最多两位小数。');
    const [whole, fraction = ''] = input.split('.');
    await api('/api/family/rate', { rateCents: Number(whole) * 100 + Number(fraction.padEnd(2, '0')) });
    await refresh();
    notify('兑换比例已保存。');
  },
  async 'create-admin'(form, values) {
    await api('/api/family/create-admin', values);
    await load();
  },
  async 'create-user'(form, values) {
    await api('/api/family/users', { ...values, role: form.dataset.role });
    dialog.close();
    await refresh();
    notify('账号已创建。');
  },
  async 'rename-user'(form, values) {
    const { id } = form.dataset;
    await api(`/api/family/users/${id}/name`, values);
    if (state.user.id === id) state.user.name = values.name.trim();
    dialog.close();
    await refresh();
    notify('昵称已更新。');
  },
  async 'delete-user'(form) {
    await api(`/api/family/users/${form.dataset.id}/delete`, {});
    dialog.close();
    await refresh();
    notify('账号已删除。');
  },
  async password(form, values) {
    await api('/api/password', values);
    form.reset();
    notify('密码已更新。');
  },
};

document.addEventListener('submit', async (event) => {
  const form = event.target;
  const type = form.dataset.form;
  if (!type) return;
  event.preventDefault();
  const submit = form.querySelector('button[type="submit"]');
  if (submit.disabled) return;
  const values = Object.fromEntries(new FormData(form));
  form.dataset.saving = 'true';
  submit.disabled = true;
  setFormError(form, '');

  try {
    if (['setup', 'login', 'join'].includes(type)) {
      if (type === 'join') values.invite = fragment().get('invite');
      const { user } = await api(`/api/${type}`, values);
      if (type === 'join') clearHash();
      await enter(user);
    } else {
      await submitActions[type](form, values);
    }
  } catch (error) {
    setFormError(form, error instanceof TypeError ? '连接失败，请稍后重试。' : error.message);
    if (type === 'redemption' && error.status === 409) {
      try {
        await refresh();
        form.dataset.rate = state.data.rateCents;
        form.elements.points.max = Math.min(state.data.balance.available, 100000000);
        form.querySelector('[data-available]').textContent = number(state.data.balance.available);
        form.querySelector('[data-rate-text]').textContent = `1 积分 = ${yuan(state.data.rateCents)}`;
        updateEstimate(form);
      } catch {
        // Preserve the user's input and the original message on refresh failure.
      }
    }
  } finally {
    delete form.dataset.saving;
    submit.disabled = false;
    if (type === 'vocab-review') updateReviewBar();
  }
});

document.addEventListener('change', async (event) => {
  const { target } = event;
  if (target.id === 'record-child') {
    state.recordChildId = target.value;
    state.recordLimit = 30;
    try {
      await refresh();
      app.querySelector('#record-child')?.focus();
    } catch (error) {
      notify(error.message);
    }
  }
  if (target.id === 'vocab-language') {
    state.vocabView.language = target.value;
    state.vocabView.limit = 30;
    updateVocabularyResults();
  }
  if (target.dataset.reviewCard) {
    if (!target.checked) state.vocabView.selected.delete(target.dataset.reviewCard);
    else if (state.vocabView.selected.size < 100) state.vocabView.selected.add(target.dataset.reviewCard);
    else {
      target.checked = false;
      notify('每批最多复习 100 张单词卡。');
    }
    updateReviewBar();
  }
  if (target.id === 'activity-filter' || target.id === 'status-filter') {
    state[target.id === 'activity-filter' ? 'category' : 'status'] = target.value;
    state.limit = 30;
    shell();
    document.getElementById(target.id).focus();
  }
  if (target.id === 'child-picker') {
    state.childId = target.value;
    state.limit = 30;
    if (fragment().has('exchange')) clearHash();
    try {
      await refresh();
      document.getElementById(target.id)?.focus();
    } catch (error) {
      notify(error.message);
    }
  }
  if (target.name === 'category' && ['activity', 'record-task'].includes(target.form?.dataset.form)) {
    const custom = target.value === 'other';
    target.form.querySelector('[data-other-label]').hidden = !custom;
    target.form.elements.otherLabel.disabled = !custom;
  }
  if (target.name === 'screenshot') {
    releasePreview();
    const preview = dialogContent.querySelector('.upload-preview');
    const file = target.files[0];
    const valid = file && file.size <= 5 * 1024 * 1024 && ['image/png', 'image/jpeg', 'image/webp'].includes(file.type);
    preview.hidden = !valid;
    if (valid) {
      uploadPreview = URL.createObjectURL(file);
      preview.querySelector('img').src = uploadPreview;
    }
  }
});

document.addEventListener('input', (event) => {
  const { target } = event;
  if (target.id === 'vocab-search') {
    state.vocabView.search = target.value;
    state.vocabView.limit = 30;
    updateVocabularyResults();
  }
  if (target.name === 'pointsPerWord' && target.form?.dataset.form === 'vocab-review') {
    state.vocabView.reviewPoints = target.value === '' ? null : Number(target.value);
    updateReviewBar();
  }
  if (target.name === 'points' && ['redemption', 'record-redemption'].includes(target.form?.dataset.form)) updateEstimate(target.form);
});

dialog.addEventListener('close', () => {
  dialogContent.querySelector('[data-form="admin-entry"]')?.reset();
  releasePreview();
  document.body.append(toast);
});
dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
window.addEventListener('hashchange', load);
window.addEventListener('pageshow', (event) => { if (event.persisted && profile === 'admin') void load(); });
if (androidApp) {
  document.addEventListener('rewards-app-back', (event) => {
    if (!state.user || !state.data) return;
    const home = isAdmin() ? 'manage' : 'overview';
    if (state.view === home) return;
    event.preventDefault();
    void clickActions.navigate(home).catch(() => notify('暂时无法返回，请重试。'));
  });
}

async function poll() {
  if (!state.user || !state.data || document.hidden || dialog.open || ['manage', 'account', 'vocabulary'].includes(state.view)
      || fragment().has('invite') || refreshing) return;
  refreshing = true;
  try {
    await refresh(false);
  } catch (error) {
    if (error.status === 401 && !dialog.open && !['manage', 'account'].includes(state.view)) {
      state.user = null;
      authScreen('登录已过期，请重新登录。');
    }
  } finally {
    refreshing = false;
  }
}

setInterval(poll, 30_000);
document.addEventListener('visibilitychange', poll);
load();
