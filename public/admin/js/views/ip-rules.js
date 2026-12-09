// IP / CIDR / region deny rules for the selected application.

import { el, clear, badge, time, toast, errorBox, table, confirmDialog } from '../dom.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { listState, withQuery, pager, load, messageOf, cellText, pageHeader, cardHead, canWrite } from './common.js';

const TYPES = [
  ['ip', 'IP 地址'],
  ['cidr', 'CIDR 网段'],
  ['region', '地区代码']
];

const PLACEHOLDERS = {
  ip: '192.0.2.1 或 2001:db8::1',
  cidr: '192.0.2.0/24 或 2001:db8::/32',
  region: 'CN 或 CN-44（需配置本地地区解析器）'
};

function typeSelect(selected, includeAll = false) {
  return el('select', {},
    includeAll ? el('option', { value: '', text: '全部类型', selected: !selected }) : null,
    TYPES.map(([value, label]) => el('option', { value, text: `${label} (${value})`, selected: value === selected }))
  );
}

export async function ipRulesView(main, { query, ctx }) {
  const state = listState(query, { type: '' });
  const writable = canWrite(ctx);

  await load(main, async container => {
    clear(container);
    const refresh = () => navigate(withQuery('/ip-rules', state), { replace: true });

    let createCard = null;
    if (writable) {
      const typeInput = typeSelect('ip');
      const valueInput = el('input', { required: true, maxlength: '128', placeholder: PLACEHOLDERS.ip });
      const reasonInput = el('input', { maxlength: '500', placeholder: '可选，记录封禁原因' });
      const submit = el('button', { type: 'submit', class: 'button primary', text: '添加拒绝规则' });
      const feedback = el('div');

      typeInput.addEventListener('change', () => {
        valueInput.placeholder = PLACEHOLDERS[typeInput.value] ?? PLACEHOLDERS.ip;
      });

      const form = el('form', { class: 'stack', novalidate: true },
        el('div', { class: 'inline' },
          el('label', {}, el('span', { class: 'field-label', text: '规则类型' }), typeInput),
          el('label', { class: 'grow' }, el('span', { class: 'field-label', text: '规则值' }), valueInput),
          el('label', { class: 'grow' }, el('span', { class: 'field-label', text: '拦截原因（可选）' }), reasonInput),
          submit
        ),
        feedback
      );

      form.addEventListener('submit', async event => {
        event.preventDefault();
        clear(feedback);
        if (!valueInput.value.trim()) {
          feedback.append(errorBox('请输入规则值'));
          return;
        }
        submit.disabled = true;
        try {
          await api.createIpRule({
            type: typeInput.value,
            value: valueInput.value.trim(),
            reason: reasonInput.value.trim() || undefined,
            enabled: true
          });
          valueInput.value = '';
          reasonInput.value = '';
          toast('IP 规则已添加', 'ok');
          refresh();
        } catch (error) {
          feedback.append(errorBox(messageOf(error)));
        } finally {
          submit.disabled = false;
        }
      });

      createCard = el('section', { class: 'card' },
        cardHead('新增拒绝规则', '所有规则均为黑名单拒绝规则；未命中任何启用规则的地址默认放行。'),
        form
      );
    }

    const result = await api.listIpRules({ limit: state.limit, offset: state.offset });
    const allItems = result.items ?? [];
    const items = state.type ? allItems.filter(row => row.type === state.type) : allItems;

    const tabs = el('div', { class: 'tabs' },
      [['', '全部'], ...TYPES].map(([value, label]) => el('button', {
        type: 'button',
        class: `tab${state.type === value ? ' active' : ''}`,
        text: label,
        onclick: () => navigate(withQuery('/ip-rules', { ...state, type: value, offset: 0 }))
      }))
    );

    container.append(
      pageHeader({
        eyebrow: `内容安全 · ${ctx.appId ?? ''}`,
        title: 'IP 与地区规则',
        description: '支持 IPv4 / IPv6 单地址、CIDR 网段以及大写地区代码（如 CN、CN-44）。IPv4 映射的 IPv6 地址会自动匹配 IPv4 规则。'
      }),
      createCard,
      el('section', { class: 'card' },
        cardHead('规则列表', `共 ${result.total} 条规则`, tabs),
        table([
          { label: '类型', render: row => badge(row.type, 'accent') },
          { label: '规则值', render: row => el('span', { class: 'mono', text: cellText(row.value) }) },
          { label: '原因', render: row => cellText(row.reason) },
          { label: '状态', render: row => row.enabled === false ? badge('已停用', 'bad') : badge('启用中', 'ok') },
          { label: '更新时间', render: row => time(row.updatedAt ?? row.createdAt) },
          { label: '操作', render: row => ruleActions(row, writable, refresh) }
        ], items, { empty: '还没有配置 IP 规则' }),
        pager(result, offset => navigate(withQuery('/ip-rules', { ...state, offset })))
      )
    );
    return container;
  });
}

function ruleActions(row, writable, refresh) {
  if (!writable) return el('span', { class: 'muted small', text: '只读' });
  const toggle = el('button', {
    type: 'button',
    class: 'button small',
    text: row.enabled === false ? '启用' : '停用',
    onclick: async () => {
      try {
        await api.updateIpRule(row.id, { enabled: row.enabled === false });
        toast(row.enabled === false ? '规则已启用' : '规则已停用', 'ok');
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
        title: '删除 IP 规则',
        message: `确认删除 ${row.type} 规则「${row.value}」？`,
        confirmText: '确认删除',
        danger: true
      });
      if (!ok) return;
      try {
        await api.deleteIpRule(row.id);
        toast('规则已删除', 'ok');
        refresh();
      } catch (error) {
        toast(messageOf(error), 'error');
      }
    }
  });
  return el('div', { class: 'actions' }, toggle, remove);
}
