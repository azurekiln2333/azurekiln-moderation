// Shared helpers for list views, page headers, role/status badges, and errors.

import { el, clear, badge, errorBox } from '../dom.js';
import { ApiError } from '../api.js';
import { navigate } from '../router.js';

export const ROLE_LABELS = {
  super: ['超级管理员', 'accent'],
  admin: ['管理员', 'ok'],
  viewer: ['只读观察员', '']
};

export function roleBadge(role) {
  const [label, tone] = ROLE_LABELS[role] ?? [role ?? '—', ''];
  return badge(label, tone);
}

export function canWrite(ctx) {
  const role = ctx?.session?.role;
  return role === 'super' || role === 'admin';
}

export function isSuper(ctx) {
  return ctx?.session?.role === 'super';
}

export function pageHeader({ eyebrow, title, description, actions = null }) {
  return el('div', { class: 'page-header' },
    el('div', { class: 'page-heading' },
      eyebrow ? el('p', { class: 'page-eyebrow', text: eyebrow }) : null,
      el('h1', { text: title }),
      description ? el('p', { class: 'lede', text: description }) : null
    ),
    actions ? el('div', { class: 'actions' }, actions) : null
  );
}

export function cardHead(title, description = '', actions = null) {
  return el('div', { class: 'card-head' },
    el('div', {},
      el('h2', { text: title }),
      description ? el('p', { text: description }) : null
    ),
    actions ? el('div', { class: 'actions' }, actions) : null
  );
}

export function listState(query, defaults = {}) {
  const limit = Number(query?.get('limit') ?? defaults.limit ?? 50);
  const offset = Number(query?.get('offset') ?? defaults.offset ?? 0);
  const state = {
    ...defaults,
    limit: Number.isInteger(limit) && limit >= 1 && limit <= 100 ? limit : 50,
    offset: Number.isInteger(offset) && offset >= 0 ? offset : 0
  };
  for (const key of Object.keys(defaults)) {
    if (key === 'limit' || key === 'offset') continue;
    const value = query?.get(key);
    if (value !== null && value !== undefined) state[key] = value;
  }
  return state;
}

export function withQuery(path, params) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    if (key === 'limit' && value === 50) continue;
    if (key === 'offset' && value === 0) continue;
    query.set(key, String(value));
  }
  const suffix = query.toString();
  return suffix ? `${path}?${suffix}` : path;
}

export function pager({ total = 0, limit = 50, offset = 0 }, onMove) {
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + limit, total);
  const prev = el('button', {
    type: 'button',
    class: 'button small',
    text: '上一页',
    disabled: offset <= 0,
    onclick: () => onMove(Math.max(0, offset - limit))
  });
  const next = el('button', {
    type: 'button',
    class: 'button small',
    text: '下一页',
    disabled: offset + limit >= total,
    onclick: () => onMove(offset + limit)
  });
  return el('div', { class: 'pager' },
    el('span', { text: total === 0 ? '共 0 条记录' : `显示第 ${from}–${to} 条，共 ${total} 条` }),
    el('div', { class: 'actions' }, prev, next)
  );
}

export async function load(main, render) {
  clear(main).append(
    el('div', { class: 'boot-loader' },
      el('span', { class: 'spinner', 'aria-hidden': 'true' }),
      el('p', { class: 'muted', text: '正在加载数据…' })
    )
  );
  try {
    const content = await render(el('div'));
    clear(main).append(content);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      navigate(`/login?next=${encodeURIComponent(window.location.hash.replace(/^#/, '') || '/dashboard')}`, { replace: true });
      return;
    }
    if (error instanceof ApiError && error.code === 'no_app_selected') {
      clear(main).append(
        el('section', { class: 'card' },
          el('h2', { text: '尚未选择应用' }),
          el('p', { class: 'muted', text: '请先在“应用与密钥”中创建一个接入应用，随后即可管理词库、IP 规则、先审后发与审核队列。' }),
          el('div', { class: 'actions' },
            el('a', { class: 'button primary', href: '#/apps', text: '前往应用与密钥' })
          )
        )
      );
      return;
    }
    clear(main).append(errorBox(messageOf(error)));
  }
}

export function messageOf(error) {
  if (error instanceof ApiError) {
    return error.requestId ? `${error.message}（请求 ID：${error.requestId}）` : error.message;
  }
  return error instanceof Error ? error.message : String(error ?? '未知错误');
}

export function cellText(value) {
  return value === undefined || value === null || value === '' ? '—' : String(value);
}

export function formatDurationMs(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return '—';
  const minutes = Math.round(value / 60_000);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = value / 3_600_000;
  if (hours < 24 && Number.isInteger(hours)) return `${hours} 小时`;
  const days = value / 86_400_000;
  if (Number.isInteger(days)) return `${days} 天`;
  return `${Math.round(hours * 10) / 10} 小时`;
}
