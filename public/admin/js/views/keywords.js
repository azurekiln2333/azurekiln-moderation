// Word list management for the selected application: list by category, create,
// enable/disable, delete, and batch import/export (matching backend `{mode, items}` API).

import { el, clear, field, badge, time, toast, errorBox, table, openModal, confirmDialog } from '../dom.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { listState, withQuery, pager, load, messageOf, cellText, pageHeader, cardHead, canWrite } from './common.js';

export const CATEGORIES = ['politics', 'pornography', 'gambling', 'drugs', 'weapons', 'controlled_items',
  'fraud', 'terrorism', 'prohibited_goods', 'advertising', 'custom'];

const CATEGORY_LABELS = {
  politics: '涉政',
  pornography: '色情低俗',
  gambling: '赌博',
  drugs: '毒品',
  weapons: '武器',
  controlled_items: '管制物品',
  fraud: '诈骗',
  terrorism: '暴恐',
  prohibited_goods: '违禁品',
  advertising: '广告引流',
  custom: '自定义'
};

function categoryLabel(code) {
  return CATEGORY_LABELS[code] ? `${CATEGORY_LABELS[code]} (${code})` : code;
}

function categorySelect(selected, includeAll = false) {
  return el('select', {},
    includeAll ? el('option', { value: '', text: '全部分类', selected: !selected }) : null,
    CATEGORIES.map(code => el('option', { value: code, text: categoryLabel(code), selected: code === selected }))
  );
}

export function parseWords(raw) {
  const value = String(raw ?? '').trim();
  if (value === '') return [];
  if (value.startsWith('{') || value.startsWith('[')) {
    try {
      const parsed = JSON.parse(value);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.words) ? parsed.words
        : Array.isArray(parsed.items) ? parsed.items : [];
      return list.map(item => typeof item === 'string' ? item : item?.word)
        .filter(item => typeof item === 'string' && item.trim() !== '')
        .map(item => item.trim()).slice(0, 5000);
    } catch {
      return [];
    }
  }
  return value.split(/[\r\n,，;；\t]+/u).map(item => item.trim())
    .filter(item => item !== '').slice(0, 5000);
}

function parseImportItems(raw, fallbackCategory) {
  const trimmed = String(raw ?? '').trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.items) ? parsed.items
        : Array.isArray(parsed.words) ? parsed.words : [];
      return list.map(entry => {
        if (typeof entry === 'string') return { word: entry.trim(), category: fallbackCategory, enabled: true };
        if (entry && typeof entry.word === 'string') {
          return {
            word: entry.word.trim(),
            category: CATEGORIES.includes(entry.category) ? entry.category : fallbackCategory,
            enabled: typeof entry.enabled === 'boolean' ? entry.enabled : true
          };
        }
        return null;
      }).filter(item => item && item.word !== '').slice(0, 5000);
    } catch {
      return [];
    }
  }
  return parseWords(trimmed).map(word => ({ word, category: fallbackCategory, enabled: true }));
}

function openImportModal(done) {
  const text = el('textarea', {
    placeholder: '每行一个关键词，或逗号分隔；也可粘贴导出的 JSON（支持 [{"word","category","enabled"}]）'
  });
  const category = categorySelect('custom');
  const mode = el('select', {},
    el('option', { value: 'merge', text: '合并导入（merge：保留现有词条，跳过重复）', selected: true }),
    el('option', { value: 'replace', text: '覆盖分类（replace：先清空涉及分类再导入）' })
  );
  const feedback = el('div');
  const submit = el('button', { type: 'submit', class: 'button primary', text: '执行导入' });

  const form = el('form', { class: 'stack', novalidate: true },
    el('div', { class: 'form-grid' },
      field('默认分类', category, '纯文本导入时归属该分类'),
      field('导入模式', mode, '整批事务提交，单条无效会整体回滚')
    ),
    field('词条列表（单次最多 5,000 条）', text),
    feedback
  );

  const modal = openModal({
    title: '批量导入敏感词',
    wide: true,
    body: form,
    footer: [
      el('button', { type: 'button', class: 'button', text: '取消', onclick: () => modal.close() }),
      submit
    ]
  });

  submit.addEventListener('click', () => form.requestSubmit());
  form.addEventListener('submit', async event => {
    event.preventDefault();
    clear(feedback);
    const items = parseImportItems(text.value, category.value);
    if (items.length === 0) {
      feedback.append(errorBox('没有解析到任何有效词条'));
      return;
    }
    submit.disabled = true;
    try {
      const result = await api.importKeywords({ mode: mode.value, items });
      toast(`导入成功：新增 ${result.created ?? 0}，更新 ${result.updated ?? 0}，跳过 ${result.skipped ?? 0}`, 'ok');
      modal.close();
      done();
    } catch (error) {
      feedback.append(errorBox(messageOf(error)));
    } finally {
      submit.disabled = false;
    }
  });
}

async function exportKeywords(category, format = 'json') {
  try {
    const result = await api.exportKeywords();
    const allItems = Array.isArray(result?.items) ? result.items : [];
    const filtered = category ? allItems.filter(item => item.category === category) : allItems;
    if (filtered.length === 0) {
      toast('当前筛选范围内没有可导出的词条', 'warn');
      return;
    }
    const content = format === 'txt'
      ? `${filtered.map(item => item.word).join('\n')}\n`
      : `${JSON.stringify({ items: filtered }, null, 2)}\n`;
    const mime = format === 'txt' ? 'text/plain;charset=utf-8' : 'application/json;charset=utf-8';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = el('a', { href: url, download: `keywords-${category || 'all'}.${format}` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`已导出 ${filtered.length} 条关键词`, 'ok');
  } catch (error) {
    toast(messageOf(error), 'error');
  }
}

export async function keywordsView(main, { query, ctx }) {
  const state = listState(query, { category: '' });
  const writable = canWrite(ctx);

  await load(main, async container => {
    clear(container);
    const refresh = () => navigate(withQuery('/keywords', state), { replace: true });

    const categoryFilter = categorySelect(state.category, true);
    const filterForm = el('form', { class: 'inline', role: 'search' },
      el('label', {}, el('span', { class: 'field-label', text: '分类筛选' }), categoryFilter),
      el('button', { type: 'submit', class: 'button', text: '应用筛选' }),
      el('button', { type: 'button', class: 'button', text: '导出 JSON', onclick: () => exportKeywords(state.category, 'json') }),
      el('button', { type: 'button', class: 'button', text: '导出 TXT', onclick: () => exportKeywords(state.category, 'txt') })
    );
    filterForm.addEventListener('submit', event => {
      event.preventDefault();
      navigate(withQuery('/keywords', { ...state, category: categoryFilter.value, offset: 0 }));
    });

    const result = await api.listKeywords({
      limit: state.limit,
      offset: state.offset,
      category: state.category || undefined
    });
    const items = result.items ?? [];

    let createCard = null;
    if (writable) {
      const wordInput = el('input', { name: 'word', required: true, maxlength: '128', placeholder: '输入敏感词（自动繁简转换与归一化匹配）' });
      const catInput = categorySelect(state.category || 'custom');
      const submit = el('button', { type: 'submit', class: 'button primary', text: '添加关键词' });
      const feedback = el('div');
      const form = el('form', { class: 'stack', novalidate: true },
        el('div', { class: 'inline' },
          el('label', { class: 'grow' }, el('span', { class: 'field-label', text: '关键词' }), wordInput),
          el('label', {}, el('span', { class: 'field-label', text: '分类' }), catInput),
          submit
        ),
        feedback
      );
      form.addEventListener('submit', async event => {
        event.preventDefault();
        clear(feedback);
        if (!wordInput.value.trim()) { feedback.append(errorBox('请输入关键词')); return; }
        submit.disabled = true;
        try {
          await api.createKeyword({ word: wordInput.value.trim(), category: catInput.value, enabled: true });
          wordInput.value = '';
          toast('关键词已添加并立即生效', 'ok');
          refresh();
        } catch (error) {
          feedback.append(errorBox(messageOf(error)));
        } finally {
          submit.disabled = false;
        }
      });
      createCard = el('section', { class: 'card' },
        cardHead('快速新增关键词', '新增与变更在本进程即时生效，多进程共享数据库时 60 秒内自动同步。'),
        form
      );
    }

    container.append(
      pageHeader({
        eyebrow: `内容安全 · ${ctx.appId ?? ''}`,
        title: '敏感词库',
        description: '命中启用中词条的文本将被直接拦截（decision: block）。服务对输入与词条执行 NFKC + 繁简转换 + 符号清洗。',
        actions: writable
          ? el('button', { type: 'button', class: 'button primary', text: '批量导入词条', onclick: () => openImportModal(refresh) })
          : null
      }),
      createCard,
      el('section', { class: 'card' },
        cardHead('词条列表', `共 ${result.total} 条记录`),
        filterForm,
        table([
          { label: '关键词', render: row => el('strong', { text: cellText(row.word) }) },
          { label: '分类', render: row => badge(CATEGORY_LABELS[row.category] ?? row.category, 'accent') },
          { label: '状态', render: row => row.enabled === false ? badge('已停用', 'bad') : badge('启用中', 'ok') },
          { label: '更新时间', render: row => time(row.updatedAt ?? row.createdAt) },
          { label: '操作', render: row => keywordActions(row, writable, refresh) }
        ], items, { empty: '没有匹配的关键词' }),
        pager(result, offset => navigate(withQuery('/keywords', { ...state, offset })))
      )
    );
    return container;
  });
}

function keywordActions(row, writable, refresh) {
  if (!writable) return el('span', { class: 'muted small', text: '只读' });
  const toggle = el('button', {
    type: 'button',
    class: 'button small',
    text: row.enabled === false ? '启用' : '停用',
    onclick: async () => {
      try {
        await api.updateKeyword(row.id, { enabled: row.enabled === false });
        toast(row.enabled === false ? '已启用' : '已停用', 'ok');
        refresh();
      } catch (error) {
        toast(messageOf(error), 'error');
      }
    }
  });
  const remove = el('button', {
    type: 'button',
    class: 'button small danger',
    text: '删除',
    onclick: async () => {
      const ok = await confirmDialog({
        title: '删除关键词',
        message: `确认删除关键词「${row.word}」？`,
        confirmText: '确认删除',
        danger: true
      });
      if (!ok) return;
      try {
        await api.deleteKeyword(row.id);
        toast('已删除关键词', 'ok');
        refresh();
      } catch (error) {
        toast(messageOf(error), 'error');
      }
    }
  });
  return el('div', { class: 'actions' }, toggle, remove);
}
