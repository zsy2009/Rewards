import { languageAwards } from './vocabulary-points.js';
import { createId } from './request-id.js';

export function resetVocabularyState() {
  return { mode: 'learn', search: '', language: '', limit: 30, selected: new Set(), reviewPoints: null };
}

const defaultLanguages = ['de', 'en', 'zh'];
const normalize = (value) => value.normalize('NFKC').toLowerCase();

function matchingCards(data, view) {
  const query = normalize(view.search.trim());
  const cards = data.cards.filter(({ terms }) => (!view.language || terms.some(({ language }) => language === view.language))
    && (!query || terms.some(({ term }) => normalize(term).includes(query))));
  if (view.mode === 'review') {
    cards.sort((first, second) => Number(canReview(second, data.day)) - Number(canReview(first, data.day)));
  }
  return cards;
}

function canReview(card, day) {
  return card.lastReviewDay !== day && card.terms.some(({ learned }) => learned);
}

export function reviewChoices(data, view) {
  return matchingCards(data, view).slice(0, view.limit).filter((card) => canReview(card, data.day));
}

export function vocabularyResults(data, view, { html, button, empty }) {
  const cards = matchingCards(data, view);
  if (!cards.length) {
    return empty('study', data.cards.length ? '没有符合条件的单词卡' : '还没有单词卡',
      data.cards.length ? '试试换一个词或语言。' : '先记一个生词，保存后可以来这里复习。');
  }
  const reviewing = view.mode === 'review';
  const contents = cards.slice(0, view.limit).map((card) => {
    const primary = card.terms.find(({ language }) => language !== 'zh' && language === card.primaryLanguage)
      ?? card.terms.find(({ language }) => language !== 'zh');
    const word = primary?.term ?? '';
    const others = card.terms.filter(({ language }) => language !== primary?.language)
      .sort((first, second) => Number(first.language === 'zh') - Number(second.language === 'zh'));
    const translations = others.length
      ? `<dl class="vocab-translations">${others.map(({ language, term }) =>
        `<div><dt>${html(data.languages[language])}</dt><dd>${html(term)}</dd></div>`).join('')}</dl>`
      : '';
    const reviewed = card.lastReviewDay === data.day;
    const eligible = canReview(card, data.day);
    return `<article class="vocab-card">
      <header class="vocab-card-heading">
        <div><span class="vocab-language">${html(data.languages[primary?.language])}</span><h3>${html(word)}</h3></div>
        ${reviewing && eligible ? `<label class="vocab-select"><input type="checkbox" data-review-card="${card.id}" aria-label="选择 ${html(word)}" ${view.selected.has(card.id) ? 'checked' : ''}><span>选择</span></label>` : ''}
      </header>
      ${reviewing && translations ? `<details class="vocab-answer"><summary>显示释义</summary>${translations}</details>` : translations}
      <footer class="vocab-card-footer">
        <small>${reviewed ? '今日已复习' : card.lastReviewDay ? `上次复习 ${card.lastReviewDay}` : eligible ? '待复习' : '待学习'}</small>
        ${reviewing ? '' : button('编辑或补学', 'vocab-edit', { kind: 'quiet', id: card.id })}
      </footer>
    </article>`;
  }).join('');
  return `<p class="record-count vocab-count">${cards.length} 张单词卡</p><div class="vocab-grid">${contents}</div>
    ${cards.length > view.limit ? `<div class="load-more">${button('加载更多', 'vocab-more', { kind: 'secondary' })}</div>` : ''}`;
}

export function vocabularyScreen(data, view, ui) {
  const { html, button } = ui;
  const reviewing = view.mode === 'review';
  const unit = view.reviewPoints ?? data.rules.reviewPoints;
  return `<section class="vocab-workspace">
    <div class="vocab-bar">
      <nav class="vocab-tabs" aria-label="外语学习方式">
        <button type="button" data-action="vocab-mode" data-id="learn" aria-pressed="${!reviewing}">生词</button>
        <button type="button" data-action="vocab-mode" data-id="review" aria-pressed="${reviewing}">复习</button>
      </nav>
      <label class="vocab-search"><span class="visually-hidden">搜索单词</span><input type="search" id="vocab-search" placeholder="搜索单词或释义" value="${html(view.search)}"></label>
      <label class="vocab-language-filter"><span class="visually-hidden">筛选语言</span><select id="vocab-language">
        <option value="">所有语言</option>${Object.entries(data.languages).map(([code, name]) => `<option value="${code}" ${code === view.language ? 'selected' : ''}>${html(name)}</option>`).join('')}
      </select></label>
    </div>
    ${reviewing ? `<form class="panel vocab-review-bar" data-form="vocab-review" data-id="${createId()}">
      <div class="vocab-review-summary"><strong>今天的复习</strong><p class="muted">同一张单词卡每天计一次积分。</p></div>
      <div class="vocab-review-controls">
        ${button('选择可见待复习', 'vocab-select-visible', { kind: 'secondary' })}
        ${button('清空选择', 'vocab-clear-selection', { kind: 'quiet' })}
        <label class="vocab-review-unit"><span>本批每词积分</span><input name="pointsPerWord" type="number" min="0" max="100" step="1" required value="${unit}"></label>
        <span data-review-count>已选 ${view.selected.size} 张 · ${view.selected.size * unit} 分</span>
        <button class="button primary" type="submit" ${view.selected.size ? '' : 'disabled'}>完成复习</button>
      </div>
      <p class="form-error" role="alert" hidden></p>
    </form>` : ''}
    <div id="vocab-results">${vocabularyResults(data, view, ui)}</div>
  </section>`;
}

export function vocabularyForm(data, card, choices, { html, field, submitFooter }, admin) {
  const existing = new Map(card?.terms.map((term) => [term.language, term]) ?? []);
  const chosen = card ? [...existing.keys()] : choices?.languages ?? defaultLanguages;
  const selection = Object.keys(data.languages).filter((code) => chosen.includes(code));
  const source = card?.primaryLanguage ?? choices?.primaryLanguage ?? 'de';
  const adminFields = admin ? `data-child="${admin.childId}" data-updated-at="${card.updatedAt}"` : '';
  return `<form data-form="${admin ? 'record-word' : 'vocab-card'}" data-id="${createId()}" ${card ? `data-card-id="${card.id}"` : ''} ${adminFields}>
    <fieldset class="vocab-language-choices"><legend>选语言</legend><div>
      ${Object.entries(data.languages).map(([code, name]) =>
        `<label class="language-chip"><input type="checkbox" value="${code}" data-vocab-language ${selection.includes(code) ? 'checked' : ''}><span>${html(name)}</span></label>`).join('')}
    </div></fieldset>
    <div class="vocab-lookup-bar">
      ${field('查询语言', `<select name="primaryLanguage">${selection.map((code) => `<option value="${code}" ${code === source ? 'selected' : ''}>${html(data.languages[code])}</option>`).join('')}</select>`)}
      <button class="button secondary" type="button" data-run-dictionary>查词填充</button>
    </div>
    <p class="muted vocab-form-hint">输入查询语言的词，自动填充其他语言。你可以直接修改释义。</p>
    <div class="vocab-dictionary" aria-live="polite" data-dictionary-output hidden></div>
    <div class="vocab-fields">
      ${Object.entries(data.languages).map(([code, name]) => {
        const previous = existing.get(code);
        const selected = selection.includes(code);
        return `<div class="vocab-term-field" data-vocab-term="${code}" ${selected ? '' : 'hidden'}>
          ${field(`${html(name)}${code === 'zh' ? '释义' : '词汇'}`, `<input type="text" data-word="${code}" maxlength="120" list="dictionary-${code}" value="${html(previous?.term)}" ${selected ? '' : 'disabled'}>`)}
          <datalist id="dictionary-${code}"></datalist>
          ${admin || code === 'zh' ? '' : `<label class="vocab-learn-check"><input type="checkbox" data-learn="${code}" ${!previous || previous.learned ? 'checked' : ''} ${previous?.learned ? 'data-learned disabled' : ''}><span>${previous?.learned ? '已学' : '计入新学'}</span></label>`}
        </div>`;
      }).join('')}
    </div>
    ${admin ? admin.reasonField : '<p class="vocab-estimate" data-estimate aria-live="polite"></p>'}
    ${submitFooter(card ? '保存修改' : '保存生词')}
  </form>`;
}

export function getVocabularyValues(form) {
  const languages = [...form.querySelectorAll('[data-vocab-language]:checked')].map(({ value }) => value);
  const terms = languages.map((language) => ({
    language, term: form.querySelector(`[data-word="${language}"]`).value.trim(),
    learn: form.querySelector(`[data-learn="${language}"]`)?.checked ?? false,
  })).filter(({ term }) => term);
  return { languages, terms, primaryLanguage: form.elements.primaryLanguage.value };
}

export function wireVocabularyForm(form, data, api, learnedCount = 0) {
  const output = form.querySelector('[data-dictionary-output]');
  const generated = new Map();
  let matches = [];
  let timer;
  let version = 0;

  function estimate() {
    const output = form.querySelector('[data-estimate]');
    if (!output) return;
    const count = getVocabularyValues(form).terms.filter(({ language, learn }) =>
      learn && !form.querySelector(`[data-learn="${language}"]`).hasAttribute('data-learned')).length;
    const awards = languageAwards(data.rules.newLanguagePoints, learnedCount, count);
    const total = awards.reduce((sum, award) => sum + award, 0);
    const breakdown = total > 0 && awards.length > 1 ? `（${awards.map((award) => `+${award}`).join('、')}）` : '';
    output.textContent = `本次最多 +${total} 分${breakdown}，保存时自动去重。`;
  }

  function updateLanguages() {
    const { languages, primaryLanguage } = getVocabularyValues(form);
    const select = form.elements.primaryLanguage;
    select.replaceChildren(...languages.map((language) => new Option(data.languages[language], language)));
    select.value = languages.includes(primaryLanguage) ? primaryLanguage : languages[0] ?? '';
    for (const container of form.querySelectorAll('[data-vocab-term]')) {
      const code = container.dataset.vocabTerm;
      const input = container.querySelector('[data-word]');
      container.hidden = !languages.includes(code);
      input.disabled = container.hidden;
      input.required = code === select.value;
    }
    estimate();
  }

  function fill(result, replaceSource) {
    const source = form.elements.primaryLanguage.value;
    if (replaceSource) form.querySelector(`[data-word="${source}"]`).value = result.word;
    for (const [language, alternatives] of Object.entries(result.translations)) {
      const input = form.querySelector(`[data-word="${language}"]`);
      if (!input || input.disabled || language === source) continue;
      input.list.replaceChildren(...alternatives.map((value) => new Option(value, value)));
      if (!input.value.trim() || input.value === generated.get(language)) {
        input.value = alternatives[0];
        generated.set(language, input.value);
      }
    }
    estimate();
  }

  function status(message) {
    output.hidden = !message;
    output.replaceChildren(document.createTextNode(message));
  }

  async function lookup() {
    const { languages, primaryLanguage } = getVocabularyValues(form);
    const from = form.querySelector(`[data-word="${primaryLanguage}"]`)?.value.trim();
    const request = ++version;
    if (!from) {
      status('');
      return;
    }
    const params = new URLSearchParams({ source: primaryLanguage, term: from, targets: languages.join(',') });
    try {
      const found = await api(`/api/vocabulary/lookup?${params}`);
      if (!form.isConnected || version !== request) return;
      matches = found.matches;
      if (found.exact) {
        fill(matches[0], false);
        status('词典已匹配，可编辑填入的内容。');
      } else if (matches.length) {
        status('相近词');
        for (const [index, match] of matches.entries()) {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.dictionaryChoice = index;
          button.textContent = match.word;
          output.append(button);
        }
      } else {
        status('词典没有匹配，可以手动添加。');
      }
    } catch {
      if (form.isConnected && version === request) status('词典暂时不可用，可以手动添加。');
    }
  }

  function schedule() {
    clearTimeout(timer);
    version += 1;
    timer = setTimeout(lookup, 280);
  }

  function changedWord(event) {
    const language = event.target.dataset.word;
    if (!language || event.isComposing) return;
    generated.delete(language);
    if (language === form.elements.primaryLanguage.value) {
      for (const [code, previous] of generated) {
        const input = form.querySelector(`[data-word="${code}"]`);
        if (input.value === previous) input.value = '';
        input.list.replaceChildren();
      }
      generated.clear();
      status('');
      schedule();
    }
    estimate();
  }

  form.addEventListener('input', changedWord);
  form.addEventListener('compositionend', changedWord);
  form.addEventListener('change', (event) => {
    if (event.target.matches('[data-vocab-language], [name="primaryLanguage"]')) {
      updateLanguages();
      schedule();
    } else if (event.target.matches('[data-learn]')) {
      estimate();
    }
  });
  form.addEventListener('click', (event) => {
    if (event.target.matches('[data-run-dictionary]')) {
      clearTimeout(timer);
      lookup();
    }
    if (event.target.matches('[data-dictionary-choice]')) {
      fill(matches[Number(event.target.dataset.dictionaryChoice)], true);
      status('已填入选中的词。');
    }
  });
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.dataset.word === form.elements.primaryLanguage.value && !event.isComposing) {
      event.preventDefault();
      clearTimeout(timer);
      lookup();
    }
  });
  updateLanguages();
}
