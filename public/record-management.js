import { createId } from './request-id.js';

const tabs = { tasks: '任务', vocabulary: '外语词卡', redemptions: '兑换申请', changes: '变更记录' };
const changeNames = { points: '调整积分', task: '编辑任务', vocabulary: '编辑词卡', redemption: '修改兑换积分' };

function vocabularyTerms({ terms }, languages) {
  return terms.toSorted((left, right) => Number(left.language === 'zh') - Number(right.language === 'zh'))
    .map(({ language, term }) => `${languages[language]} ${term}`).join(' · ');
}

export function changeReason({ field }) {
  return field('修改说明 <span class="optional">选填</span>', '<textarea name="reason" rows="2" maxlength="300"></textarea>');
}

function changeValue(kind, value, ui) {
  const { number, yuan } = ui;
  switch (kind) {
    case 'points': return `可用 ${number(value.available)} 分`;
    case 'task': return [value.title, `${value.day} ${value.completionTime ?? ''}`.trim(), value.otherLabel || ui.categoryNames[value.category],
      `${number(value.points)} 分`, value.note].filter(Boolean).join(' · ');
    case 'vocabulary': return vocabularyTerms(value, ui.languages);
    case 'redemption': return `${number(value.points)} 分 · ${yuan(value.amountCents)} · ${ui.statusNames[value.status]}`;
  }
}

function changeRow(change, ui) {
  const { html, fullTime } = ui;
  return `<li class="record-row record-change">
    <div><strong>${changeNames[change.kind]}</strong><small>${html(change.actor)} · ${fullTime.format(new Date(change.createdAt))}</small>
      ${change.reason ? `<p>${html(change.reason)}</p>` : ''}
    </div>
    <details><summary>修改详情</summary><dl><dt>修改前</dt><dd>${html(changeValue(change.kind, change.before, ui))}</dd>
      <dt>修改后</dt><dd>${html(changeValue(change.kind, change.after, ui))}</dd></dl></details>
  </li>`;
}

export function recordsScreen(data, tab, limit, ui) {
  const { html, button, number, yuan, fullTime, empty, badge, categoryNames } = ui;
  if (!data) return '<p class="muted">正在加载记录…</p>';
  if (!data.child) return `<section class="panel">${empty('user', '暂无子女账号', '在系统管理中创建子女账号后，这里会显示对应的记录。')}</section>`;

  const filters = `<label class="child-picker"><span>子女账号</span><select id="record-child">
    ${data.children.map(({ id, name }) => `<option value="${id}" ${id === data.child.id ? 'selected' : ''}>${html(name)}</option>`).join('')}
  </select></label>`;
  const entries = {
    tasks: data.activities,
    vocabulary: data.vocabulary.cards,
    redemptions: data.redemptions,
    changes: data.changes,
  }[tab];
  const rows = {
    tasks: (task) => `<li class="record-row"><div><strong>${html(task.title)}</strong><small>${html(task.otherLabel || categoryNames[task.category])} · ${task.day}${task.completionTime ? ' ' + task.completionTime : ''} · ${number(task.points)} 分</small>
      ${task.filename ? `<a class="proof-link" href="/admin/api/activities/${task.id}/file" download>下载 ${html(task.filename)}</a>` : ''}
      </div>${button('编辑任务', 'record-task', { kind: 'secondary', id: task.id })}</li>`,
    vocabulary: (card) => {
      const primary = card.terms.find(({ language }) => language !== 'zh' && language === card.primaryLanguage)
        ?? card.terms.find(({ language }) => language !== 'zh');
      return `<li class="record-row"><div><strong>${html(primary?.term)}</strong>
        <small>${html(vocabularyTerms(card, data.vocabulary.languages))}</small>
        </div>${button('编辑词卡', 'record-word', { kind: 'secondary', id: card.id })}</li>`;
    },
    redemptions: (item) => `<li class="record-row"><div><strong>${number(item.points)} 分 · ${yuan(item.amountCents)}</strong>
      <small>${fullTime.format(new Date(item.createdAt))} ${badge(item.status)}</small></div>
      <div class="record-actions">${button('查看详情', 'detail', { kind: 'quiet', id: item.id })}
        ${['pending', 'approved'].includes(item.status) ? button('改兑换积分', 'record-redemption', { kind: 'secondary', id: item.id }) : ''}
      </div></li>`,
    changes: (entry) => changeRow(entry, { ...ui, languages: data.vocabulary.languages }),
  };
  const { available, held, spent } = data.balance;
  return `<div class="record-workspace">
    <section class="panel record-balance">${filters}
      <div class="record-totals">
        <div><small>可用积分</small><strong>${number(available)} 分</strong></div>
        <div><small>兑换处理中</small><strong>${number(held)} 分</strong></div>
        <div><small>已兑换</small><strong>${number(spent)} 分</strong></div>
      </div>
      ${button('调整积分', 'record-points', { symbol: 'plus' })}
    </section>
    <nav class="vocab-tabs record-tabs" aria-label="需要管理的记录">
      ${Object.entries(tabs).map(([id, label]) => `<button type="button" data-action="record-tab" data-id="${id}" aria-pressed="${id === tab}">${label}</button>`).join('')}
    </nav>
    <section class="panel">
      ${entries.length ? `<ul class="record-list">${entries.slice(0, limit).map(rows[tab]).join('')}</ul>`
        : empty('list', '暂无记录', '该子女账号的记录会显示在这里。')}
      ${entries.length > limit ? `<div class="load-more">${button('加载更多', 'record-more', { kind: 'secondary' })}</div>` : ''}
    </section>
  </div>`;
}

export function recordPointForm(data, ui) {
  const { html, field, number, submitFooter } = ui;
  return `<form data-form="record-points" data-id="${createId()}" data-child="${data.child.id}">
    <p class="muted">${html(data.child.name)}当前可用 ${number(data.balance.available)} 分。</p>
    <div class="field-row">${field('调整方式', '<select name="direction"><option value="add">增加</option><option value="subtract">扣减</option></select>')}
      ${field('调整积分', '<input type="number" name="points" min="1" max="100000000" step="1" required>')}</div>
    ${changeReason(ui)}${submitFooter('保存积分调整')}
  </form>`;
}

export function recordTaskForm(data, task, ui) {
  const { html, field, submitFooter, categoryNames, filterOptions } = ui;
  const locked = task.vocabularyKind ? 'readonly' : '';
  return `<form data-form="record-task" data-id="${createId()}" data-child="${data.child.id}" data-target="${task.id}" data-points="${task.points}">
    ${field('任务名称', `<input name="title" maxlength="80" value="${html(task.title)}" required>`)}
    <div class="field-row">
      ${task.vocabularyKind ? `<input type="hidden" name="category" value="${task.category}">${field('类别', '<input value="外语学习" readonly>')}`
        : field('类别', `<select name="category">${filterOptions(categoryNames, task.category)}</select>`)}
      ${field('任务积分', `<input type="number" name="points" min="0" max="${Math.max(10_000, task.points)}" step="1" value="${task.points}" required>`)}
    </div>
    <div data-other-label ${task.category === 'other' ? '' : 'hidden'}>
      ${field('自定义类别', `<input name="otherLabel" maxlength="40" value="${html(task.otherLabel)}" ${task.category !== 'other' ? 'disabled' : ''}>`)}
    </div>
    <div class="field-row">
      ${field('完成日期', `<input type="date" name="day" value="${task.day}" max="${data.today}" ${locked} required>`)}
      ${field('完成时间', `<input type="time" name="completionTime" step="60" value="${html(task.completionTime)}" ${locked}>`)}
    </div>
    ${field('任务备注', `<textarea name="note" maxlength="300" rows="2">${html(task.note)}</textarea>`)}
    ${changeReason(ui)}${submitFooter('保存任务修改')}
  </form>`;
}

export function recordRedemptionForm(data, item, ui) {
  const { field, number, yuan, submitFooter } = ui;
  const limit = Math.min(100000000, data.balance.available + item.points);
  return `<form data-form="record-redemption" data-id="${createId()}" data-child="${data.child.id}"
      data-target="${item.id}" data-revision="${item.revision}" data-rate="${item.rateCents}">
    <p class="muted">当前 ${number(item.points)} 分，折合 ${yuan(item.amountCents)}。保存后按新金额进入家长审批。</p>
    ${field('修改后的兑换积分', `<input type="number" name="points" min="1" max="${limit}" step="1" value="${item.points}" required>`)}
    <div class="amount-preview"><span>修改后的金额</span><output aria-live="polite">${yuan(item.amountCents)}</output></div>
    ${changeReason(ui)}${submitFooter('保存兑换修改')}
  </form>`;
}
