// Applications and their api/admin keys: create, rename, enable/disable,
// inspect keys, rotate with grace window, revoke, and delete.

import { el, clear, field, badge, time, toast, errorBox, table, openModal, confirmDialog, copyText, icon } from '../dom.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { listState, withQuery, pager, load, messageOf, cellText, pageHeader, cardHead, canWrite, isSuper } from './common.js';

const KEY_STATE = {
  active: ['有效', 'ok'],
  grace: ['轮换宽限中', 'warn'],
  revoked: ['已吊销', 'bad'],
  none: ['无有效密钥', 'bad']
};

function keyStatusBadge(label, state) {
  const [text, tone] = KEY_STATE[state] ?? [state ?? '—', ''];
  return badge(`${label}: ${text}`, tone);
}

function showSecretModal({ title, appId, apiKey, adminKey, graceUntil = null, onDone }) {
  const entries = [];
  if (apiKey) entries.push(['API Key（用于 /v1 文本/图片/IP 检测与举报）', apiKey]);
  if (adminKey) entries.push(['Admin Key（用于 /v1/admin/* 接口管理）', adminKey]);

  const box = el('div', { class: 'secret-reveal stack' },
    el('p', { class: 'small', text: '密钥明文仅在此处展示一次，服务端仅保存 SHA-256 散列值，关闭窗口后无法再次查看。' }),
    graceUntil ? el('p', { class: 'small muted', text: `旧密钥将在宽限期（至 ${new Date(graceUntil).toLocaleString()}）结束后自动失效。` }) : null,
    ...entries.map(([label, value]) => el('div', { class: 'stack' },
      el('span', { class: 'small muted', text: label }),
      el('code', { class: 'otp', text: value }),
      el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'button small', onclick: () => copyText(value, '已复制密钥') }, icon('copy', 14), '复制该密钥')
      )
    ))
  );

  const copyAll = () => copyText(
    [`appId=${appId}`, apiKey ? `MODERATION_API_KEY=${apiKey}` : '', adminKey ? `MODERATION_ADMIN_KEY=${adminKey}` : '']
      .filter(Boolean).join('\n'),
    '已复制全部凭据'
  );

  const modal = openModal({
    title,
    wide: true,
    body: box,
    footer: [
      el('button', { type: 'button', class: 'button', onclick: copyAll }, icon('copy', 14), '复制全部'),
      el('button', { type: 'button', class: 'button primary', text: '我已妥善保存', onclick: () => { modal.close(); onDone?.(); } })
    ]
  });
}

function openCreateModal(onCreated) {
  const appIdInput = el('input', {
    name: 'appId',
    required: true,
    maxlength: '64',
    pattern: '[A-Za-z0-9_-]+',
    placeholder: '例如 qflistudio 或 azurekiln-oauth2'
  });
  const nameInput = el('input', {
    name: 'name',
    maxlength: '128',
    placeholder: '可选，便于识别的应用展示名'
  });
  const feedback = el('div');
  const submit = el('button', { type: 'submit', class: 'button primary', text: '创建并签发密钥' });

  const form = el('form', { class: 'stack', novalidate: true },
    field('应用 ID（appId）', appIdInput, '1–64 个字符，仅限字母、数字、下划线和连字符，创建后不可修改'),
    field('显示名称（可选）', nameInput),
    feedback
  );

  const modal = openModal({
    title: '接入新应用',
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
    if (!appIdInput.value.trim()) {
      feedback.append(errorBox('请填写应用 ID'));
      return;
    }
    submit.disabled = true;
    try {
      const result = await api.createApp({
        appId: appIdInput.value.trim(),
        name: nameInput.value.trim() || undefined
      });
      modal.close();
      showSecretModal({
        title: `应用 ${result.app.appId} 已创建`,
        appId: result.app.appId,
        apiKey: result.keys?.apiKey,
        adminKey: result.keys?.adminKey,
        onDone: () => onCreated(result.app)
      });
    } catch (error) {
      feedback.append(errorBox(messageOf(error)));
    } finally {
      submit.disabled = false;
    }
  });
}

function openEditModal(app, onUpdated) {
  const nameInput = el('input', { value: app.name ?? '', maxlength: '128', placeholder: '留空则清除自定义名称' });
  const feedback = el('div');
  const submit = el('button', { type: 'submit', class: 'button primary', text: '保存修改' });
  const form = el('form', { class: 'stack', novalidate: true },
    field('应用 ID', el('input', { value: app.appId, readOnly: true })),
    field('应用名称', nameInput),
    feedback
  );
  const modal = openModal({
    title: `编辑应用 · ${app.appId}`,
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
    submit.disabled = true;
    try {
      await api.updateApp(app.appId, { name: nameInput.value.trim() || null });
      toast('应用信息已更新', 'ok');
      modal.close();
      onUpdated();
    } catch (error) {
      feedback.append(errorBox(messageOf(error)));
    } finally {
      submit.disabled = false;
    }
  });
}

async function openKeysModal(app, writable, onChanged) {
  const host = el('div', { class: 'stack' }, el('p', { class: 'muted', text: '正在加载密钥列表…' }));
  const modal = openModal({
    title: `密钥管理 · ${app.appId}`,
    wide: true,
    body: host,
    footer: el('button', { type: 'button', class: 'button', text: '关闭', onclick: () => modal.close() })
  });

  const renderKeys = async () => {
    try {
      const res = await api.listKeys(app.appId);
      const items = res.items ?? [];
      clear(host);

      if (writable) {
        const graceSelect = el('select', {},
          el('option', { value: '', text: '使用系统默认宽限期' }),
          el('option', { value: String(15 * 60_000), text: '15 分钟' }),
          el('option', { value: String(3_600_000), text: '1 小时' }),
          el('option', { value: String(24 * 3_600_000), text: '24 小时' }),
          el('option', { value: String(7 * 24 * 3_600_000), text: '7 天' })
        );
        const rotateBtn = el('button', {
          type: 'button',
          class: 'button primary',
          text: '轮换密钥对（签发新密钥）',
          onclick: async () => {
            rotateBtn.disabled = true;
            try {
              const body = graceSelect.value ? { graceMs: Number(graceSelect.value) } : {};
              const rotated = await api.rotateKey(app.appId, 'both', body);
              modal.close();
              showSecretModal({
                title: `已轮换 ${app.appId} 密钥对`,
                appId: app.appId,
                apiKey: rotated.apiKey,
                adminKey: rotated.adminKey,
                graceUntil: rotated.graceUntil,
                onDone: onChanged
              });
            } catch (error) {
              toast(messageOf(error), 'error');
            } finally {
              rotateBtn.disabled = false;
            }
          }
        });
        const revokeBtn = el('button', {
          type: 'button',
          class: 'button danger',
          text: '立即吊销全部有效密钥',
          onclick: async () => {
            const ok = await confirmDialog({
              title: '吊销全部密钥',
              message: `确认立即吊销应用 ${app.appId} 的全部有效与宽限期密钥？吊销后所有使用旧密钥的 /v1 请求将立即返回 401。`,
              confirmText: '立即吊销',
              danger: true
            });
            if (!ok) return;
            try {
              await api.revokeKey(app.appId, 'all', null, { reason: 'revoked in console' });
              toast('已吊销该应用的全部有效密钥', 'ok');
              onChanged();
            } catch (error) {
              toast(messageOf(error), 'error');
            }
          }
        });

        host.append(
          el('div', { class: 'inline' },
            el('label', { class: 'grow' }, el('span', { class: 'field-label', text: '轮换旧密钥宽限期' }), graceSelect),
            rotateBtn,
            revokeBtn
          )
        );
      }

      host.append(
        table([
          { label: '类型', render: row => badge(row.kind === 'admin' ? 'adminKey' : 'apiKey', row.kind === 'admin' ? 'accent' : '') },
          { label: '状态', render: row => badge(KEY_STATE[row.status]?.[0] ?? row.status, KEY_STATE[row.status]?.[1] ?? '') },
          { label: '签发时间', render: row => time(row.createdAt) },
          { label: '宽限到期 / 吊销', render: row => time(row.revokedAt ?? row.expiresAt) },
          { label: '最近使用', render: row => time(row.lastUsedAt) }
        ], items, { empty: '该应用尚无密钥记录' })
      );
    } catch (error) {
      clear(host).append(errorBox(messageOf(error)));
    }
  };

  await renderKeys();
}

export async function appsView(main, { query, ctx }) {
  const state = listState(query, { status: '', q: '' });
  const writable = canWrite(ctx);
  const superAdmin = isSuper(ctx);

  await load(main, async container => {
    clear(container);
    const refresh = async () => {
      if (ctx?.reloadSession) await ctx.reloadSession();
      navigate(withQuery('/apps', state), { replace: true });
    };

    const searchInput = el('input', { value: state.q ?? '', placeholder: '按 appId 或名称搜索' });
    const statusSelect = el('select', {},
      el('option', { value: '', text: '全部状态', selected: !state.status }),
      el('option', { value: 'active', text: '启用中', selected: state.status === 'active' }),
      el('option', { value: 'disabled', text: '已停用', selected: state.status === 'disabled' })
    );
    const filterForm = el('form', { class: 'inline', role: 'search' },
      el('label', { class: 'grow' }, el('span', { class: 'field-label', text: '搜索' }), searchInput),
      el('label', {}, el('span', { class: 'field-label', text: '状态' }), statusSelect),
      el('button', { type: 'submit', class: 'button', text: '筛选' })
    );
    filterForm.addEventListener('submit', event => {
      event.preventDefault();
      navigate(withQuery('/apps', { ...state, q: searchInput.value.trim(), status: statusSelect.value, offset: 0 }));
    });

    const listResult = await api.listApps({
      limit: state.limit,
      offset: state.offset,
      status: state.status || undefined,
      q: state.q || undefined
    });
    const items = listResult.items ?? [];

    container.append(
      pageHeader({
        eyebrow: '接入管理',
        title: '应用与密钥',
        description: '每个应用拥有独立的敏感词库、IP 规则、先审后发策略与审计记录。所有密钥仅以散列形式保存在数据库。',
        actions: writable
          ? el('button', {
              type: 'button',
              class: 'button primary',
              text: '接入新应用',
              onclick: () => openCreateModal(async createdApp => {
                if (ctx?.selectApp) ctx.selectApp(createdApp.appId, { navigateTo: null });
                await refresh();
              })
            })
          : null
      }),
      el('section', { class: 'card' },
        cardHead('已接入应用', `共 ${listResult.total} 个应用`),
        filterForm,
        table([
          {
            label: '应用 ID',
            render: row => el('div', { class: 'actions' },
              el('span', { class: 'mono', text: cellText(row.appId) }),
              row.appId === ctx.appId ? badge('当前工作区', 'accent') : null
            )
          },
          { label: '名称', render: row => cellText(row.name) },
          { label: '状态', render: row => row.status === 'disabled' ? badge('已停用', 'bad') : badge('启用中', 'ok') },
          {
            label: '密钥状态',
            render: row => el('div', { class: 'actions' },
              keyStatusBadge('API', row.keySummary?.api ?? 'none'),
              keyStatusBadge('Admin', row.keySummary?.admin ?? 'none')
            )
          },
          { label: '更新时间', render: row => time(row.updatedAt) },
          {
            label: '操作',
            render: row => appActions(row, { ctx, writable, superAdmin, refresh })
          }
        ], items, { empty: '还没有接入任何应用，点击右上角“接入新应用”开始。' }),
        pager(listResult, offset => navigate(withQuery('/apps', { ...state, offset })))
      )
    );
    return container;
  });
}

function appActions(row, { ctx, writable, superAdmin, refresh }) {
  const active = row.status !== 'disabled';
  const buttons = [];

  if (row.appId !== ctx.appId) {
    buttons.push(el('button', {
      type: 'button',
      class: 'button small',
      text: '设为当前',
      onclick: () => {
        ctx.selectApp?.(row.appId, { navigateTo: null });
        toast(`已切换当前应用为 ${row.appId}`, 'ok');
        refresh();
      }
    }));
  }

  buttons.push(el('button', {
    type: 'button',
    class: 'button small',
    text: '密钥管理',
    onclick: () => openKeysModal(row, writable, refresh)
  }));

  if (writable) {
    buttons.push(el('button', {
      type: 'button',
      class: 'button small',
      text: '编辑',
      onclick: () => openEditModal(row, refresh)
    }));

    buttons.push(el('button', {
      type: 'button',
      class: `button small${active ? ' danger' : ''}`,
      text: active ? '停用' : '启用',
      onclick: async () => {
        if (active) {
          const ok = await confirmDialog({
            title: `停用应用 ${row.appId}`,
            message: '停用后该应用的所有 /v1 请求将立即被拒绝（返回 401），已保存的词库与数据会保留。',
            confirmText: '确认停用',
            danger: true
          });
          if (!ok) return;
        }
        try {
          await api.setAppEnabled(row.appId, !active);
          toast(active ? '应用已停用' : '应用已重新启用', 'ok');
          await refresh();
        } catch (error) {
          toast(messageOf(error), 'error');
        }
      }
    }));
  }

  if (superAdmin) {
    buttons.push(el('button', {
      type: 'button',
      class: 'button small danger',
      text: '删除',
      onclick: async () => {
        const ok = await confirmDialog({
          title: `永久删除应用 ${row.appId}`,
          message: '此操作将删除该应用的全部密钥、词库、IP 规则、审核记录和审计日志，且不可恢复！',
          confirmText: '确认永久删除',
          danger: true
        });
        if (!ok) return;
        try {
          await api.deleteApp(row.appId);
          toast(`应用 ${row.appId} 已删除`, 'ok');
          await refresh();
        } catch (error) {
          toast(messageOf(error), 'error');
        }
      }
    }));
  }

  return el('div', { class: 'actions' }, buttons);
}
