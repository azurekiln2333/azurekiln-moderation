// Audit log query: per-app audit trail plus super-admin system (`_system`) audit view.

import { el, clear, badge, time, table } from '../dom.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { listState, withQuery, pager, load, cellText, pageHeader, cardHead, isSuper } from './common.js';

const DECISION_TONE = { pass: 'ok', block: 'bad', review: 'warn', accept: 'ok', reject: 'bad' };

const TENANT_ACTIONS = [
  'text.check', 'image.check', 'ip.check', 'review.policy', 'review.resolve',
  'report.submit', 'report.handle', 'keyword.create', 'keyword.update',
  'keyword.delete', 'keyword.import', 'ip_rule.create', 'ip_rule.update', 'ip_rule.delete'
];

const SYSTEM_ACTIONS = [
  'admin.setup', 'admin.login.success', 'admin.login.failure', 'admin.login.oidc_failed',
  'admin.logout', 'admin.password.change', 'admin.session.revoke_all',
  'admin.app.create', 'admin.app.update', 'admin.app.delete',
  'admin.key.issue', 'admin.key.rotate', 'admin.key.revoke',
  'admin.user.create', 'admin.user.update', 'admin.user.password', 'admin.user.delete', 'admin.user.oidc_provision',
  'admin.settings.update', 'admin.oidc.update', 'admin.oidc.delete'
];

export async function auditView(main, { query, ctx }) {
  const superAdmin = isSuper(ctx);
  const state = listState(query, { scope: 'app', action: '' });
  const scope = superAdmin && state.scope === 'system' ? 'system' : 'app';

  await load(main, async container => {
    clear(container);
    const actionInput = el('input', {
      value: state.action ?? '',
      maxlength: '64',
      placeholder: scope === 'system' ? '例如 admin.login.success' : '例如 text.check',
      list: 'audit-actions'
    });
    const filterForm = el('form', { class: 'inline', role: 'search' },
      el('label', { class: 'grow' },
        el('span', { class: 'field-label', text: '按动作精确筛选' }),
        actionInput,
        el('datalist', { id: 'audit-actions' },
          (scope === 'system' ? SYSTEM_ACTIONS : TENANT_ACTIONS).map(value => el('option', { value }))
        )
      ),
      el('button', { type: 'submit', class: 'button', text: '查询' }),
      state.action
        ? el('button', {
            type: 'button',
            class: 'button ghost',
            text: '清除筛选',
            onclick: () => navigate(withQuery('/audit', { ...state, scope, action: '', offset: 0 }))
          })
        : null
    );
    filterForm.addEventListener('submit', event => {
      event.preventDefault();
      navigate(withQuery('/audit', { ...state, scope, action: actionInput.value.trim(), offset: 0 }));
    });

    const result = scope === 'system'
      ? await api.listSystemAudit({ limit: state.limit, offset: state.offset, action: state.action || undefined })
      : await api.listAudit({ limit: state.limit, offset: state.offset, action: state.action || undefined });
    const items = result.items ?? [];

    const scopeTabs = superAdmin
      ? el('div', { class: 'tabs' },
          el('button', {
            type: 'button',
            class: `tab${scope === 'app' ? ' active' : ''}`,
            text: `应用审计 (${ctx.appId ?? '未选择'})`,
            onclick: () => navigate(withQuery('/audit', { scope: 'app', action: '', offset: 0 }))
          }),
          el('button', {
            type: 'button',
            class: `tab${scope === 'system' ? ' active' : ''}`,
            text: '系统管理审计 (_system)',
            onclick: () => navigate(withQuery('/audit', { scope: 'system', action: '', offset: 0 }))
          })
        )
      : null;

    container.append(
      pageHeader({
        eyebrow: scope === 'system' ? '系统审计' : `内容安全 · ${ctx.appId ?? ''}`,
        title: '审计日志',
        description: '审计日志保留 365 天，仅记录资源 ID、分类与操作动作，不保存待检原文或明文密钥。'
      }),
      el('section', { class: 'card' },
        cardHead(scope === 'system' ? '后台与系统事件' : '应用审核与配置事件', `共 ${result.total} 条记录`, scopeTabs),
        filterForm,
        table([
          { label: '时间', render: row => time(row.createdAt) },
          { label: '动作', render: row => el('span', { class: 'mono nowrap', text: cellText(row.action) }) },
          { label: '操作人', render: row => el('span', { class: 'mono nowrap', text: cellText(row.actorId) }) },
          { label: '目标', render: row => el('span', { class: 'mono', text: cellText(row.targetId) }) },
          { label: '结果', render: row => row.decision ? badge(row.decision, DECISION_TONE[row.decision] ?? '') : '—' },
          {
            label: '附加数据',
            render: row => el('code', {
              class: 'mono small',
              text: row.data && Object.keys(row.data).length ? JSON.stringify(row.data) : '—'
            })
          }
        ], items, { empty: '没有匹配的审计记录' }),
        pager(result, offset => navigate(withQuery('/audit', { ...state, scope, offset })))
      )
    );
    return container;
  });
}
