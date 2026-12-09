// Administrator accounts (super only): create, edit profile/email/role, unbind SSO,
// reset password, enable/disable, delete.

import { el, clear, field, checkboxField, badge, time, toast, errorBox, table, openModal, confirmDialog } from '../dom.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { listState, withQuery, pager, load, messageOf, cellText, pageHeader, cardHead, roleBadge } from './common.js';

const ROLES = [
  ['super', '超级管理员（super：全部权限含账号与系统设置）'],
  ['admin', '管理员（admin：应用、密钥与内容安全管理）'],
  ['viewer', '只读观察员（viewer：仅查看数据）']
];

function roleSelect(selected = 'admin') {
  return el('select', {},
    ROLES.map(([value, label]) => el('option', { value, text: label, selected: value === selected }))
  );
}

function openCreateModal(refresh) {
  const usernameInput = el('input', { required: true, minlength: '3', maxlength: '64', autocomplete: 'off', placeholder: '例如 ops.alice' });
  const displayNameInput = el('input', { maxlength: '128', placeholder: '可选，显示名称' });
  const emailInput = el('input', { type: 'email', maxlength: '254', placeholder: '可选，用于绑定 AzureKiln SSO 账号' });
  const passwordInput = el('input', { type: 'password', required: true, minlength: '12', autocomplete: 'new-password', placeholder: '至少 12 位' });
  const roleInput = roleSelect('admin');
  const feedback = el('div');
  const submit = el('button', { type: 'submit', class: 'button primary', text: '创建管理员' });

  const form = el('form', { class: 'stack', novalidate: true },
    el('div', { class: 'form-grid' },
      field('用户名', usernameInput, '3–64 位，支持 A-Z a-z 0-9 . _ @ -'),
      field('显示名称（可选）', displayNameInput),
      field('邮箱（可选）', emailInput, '与 AzureKiln SSO 邮箱一致时首次登录自动绑定'),
      field('角色', roleInput),
      field('初始密码（至少 12 位）', passwordInput, '服务端使用 scrypt 散列存储', { span2: true })
    ),
    feedback
  );

  const modal = openModal({
    title: '新增管理员账号',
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
    if (!usernameInput.value.trim() || passwordInput.value.length < 12) {
      feedback.append(errorBox('请填写有效用户名及至少 12 位初始密码'));
      return;
    }
    submit.disabled = true;
    try {
      await api.createAdmin({
        username: usernameInput.value.trim(),
        password: passwordInput.value,
        displayName: displayNameInput.value.trim() || null,
        email: emailInput.value.trim() || null,
        role: roleInput.value
      });
      toast('管理员账号已创建', 'ok');
      modal.close();
      refresh();
    } catch (error) {
      feedback.append(errorBox(messageOf(error)));
    } finally {
      submit.disabled = false;
    }
  });
}

function openEditModal(row, refresh) {
  const displayNameInput = el('input', { value: row.displayName ?? '', maxlength: '128', placeholder: '留空清除' });
  const emailInput = el('input', { type: 'email', value: row.email ?? '', maxlength: '254', placeholder: '填写邮箱以便绑定 AzureKiln SSO' });
  const roleInput = roleSelect(row.role);
  const unbindInput = el('input', { type: 'checkbox' });
  const feedback = el('div');
  const submit = el('button', { type: 'submit', class: 'button primary', text: '保存更改' });

  const form = el('form', { class: 'stack', novalidate: true },
    field('用户名', el('input', { value: row.username, readOnly: true })),
    el('div', { class: 'form-grid' },
      field('显示名称', displayNameInput),
      field('角色', roleInput, '修改角色将立即注销该账号的活动会话'),
      field('绑定邮箱（SSO 匹配）', emailInput, '启用 SSO 时按已验证邮箱关联本账号', { span2: true })
    ),
    row.oidcBound
      ? checkboxField('解除现有 SSO 主体绑定', `当前已绑定主体：${row.oidcSub ?? '—'}（解绑后下次 SSO 登录将按邮箱重新绑定）`, unbindInput)
      : null,
    feedback
  );

  const modal = openModal({
    title: `编辑管理员 · ${row.username}`,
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
    submit.disabled = true;
    try {
      const patch = {
        displayName: displayNameInput.value.trim() || null,
        email: emailInput.value.trim() || null,
        role: roleInput.value
      };
      if (row.oidcBound && unbindInput.checked) patch.unbindOidc = true;
      await api.updateAdmin(row.adminId, patch);
      toast('管理员资料已更新', 'ok');
      modal.close();
      refresh();
    } catch (error) {
      feedback.append(errorBox(messageOf(error)));
    } finally {
      submit.disabled = false;
    }
  });
}

function openResetPasswordModal(row) {
  const newPasswordInput = el('input', { type: 'password', required: true, minlength: '12', autocomplete: 'new-password', placeholder: '至少 12 位新密码' });
  const mustChangeInput = el('input', { type: 'checkbox', checked: true });
  const feedback = el('div');
  const submit = el('button', { type: 'submit', class: 'button primary', text: '重置密码并踢出旧会话' });

  const form = el('form', { class: 'stack', novalidate: true },
    field('新密码（至少 12 位）', newPasswordInput),
    checkboxField('下次登录强制修改密码', '建议为临时密码开启此项', mustChangeInput),
    feedback
  );

  const modal = openModal({
    title: `重置密码 · ${row.username}`,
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
    if (newPasswordInput.value.length < 12) {
      feedback.append(errorBox('新密码长度至少为 12 位'));
      return;
    }
    submit.disabled = true;
    try {
      await api.resetAdminPassword(row.adminId, {
        newPassword: newPasswordInput.value,
        mustChangePassword: mustChangeInput.checked
      });
      toast(`已重置 ${row.username} 的密码并注销其所有活动会话`, 'ok');
      modal.close();
    } catch (error) {
      feedback.append(errorBox(messageOf(error)));
    } finally {
      submit.disabled = false;
    }
  });
}

export async function adminsView(main, { query, ctx }) {
  const state = listState(query, { role: '', status: '' });

  await load(main, async container => {
    clear(container);
    const refresh = () => navigate(withQuery('/admins', state), { replace: true });
    const result = await api.listAdmins({
      limit: state.limit,
      offset: state.offset,
      role: state.role || undefined,
      status: state.status || undefined
    });
    const items = result.items ?? [];
    const selfId = ctx.session?.admin?.adminId;

    const tabs = el('div', { class: 'tabs' },
      [['', '全部角色'], ['super', '超级管理员'], ['admin', '管理员'], ['viewer', '只读']].map(([value, label]) => el('button', {
        type: 'button',
        class: `tab${state.role === value ? ' active' : ''}`,
        text: label,
        onclick: () => navigate(withQuery('/admins', { ...state, role: value, offset: 0 }))
      }))
    );

    container.append(
      pageHeader({
        eyebrow: '系统与权限',
        title: '管理员账号',
        description: '管理控制台操作员账号、权限角色与 AzureKiln SSO 邮箱/主体绑定。请至少保留一个启用的超级管理员。',
        actions: el('button', { type: 'button', class: 'button primary', text: '新增管理员', onclick: () => openCreateModal(refresh) })
      }),
      el('section', { class: 'card' },
        cardHead('账号列表', `共 ${result.total} 个管理员`, tabs),
        table([
          {
            label: '账号',
            render: row => el('div', {},
              el('strong', { class: 'mono', text: cellText(row.username) }),
              row.displayName ? el('div', { class: 'small muted', text: row.displayName }) : null
            )
          },
          { label: '邮箱', render: row => el('span', { class: 'mono small', text: cellText(row.email) }) },
          { label: '角色', render: row => roleBadge(row.role) },
          { label: 'SSO 绑定', render: row => row.oidcBound ? badge('已绑定 SSO', 'ok') : badge('未绑定') },
          { label: '状态', render: row => row.status === 'disabled' ? badge('已停用', 'bad') : badge('启用中', 'ok') },
          { label: '最近登录', render: row => time(row.lastLoginAt) },
          { label: '操作', render: row => adminActions(row, selfId, refresh) }
        ], items, { empty: '暂无管理员账号' }),
        pager(result, offset => navigate(withQuery('/admins', { ...state, offset })))
      )
    );
    return container;
  });
}

function adminActions(row, selfId, refresh) {
  const isSelf = row.adminId === selfId;
  const active = row.status !== 'disabled';
  return el('div', { class: 'actions' },
    el('button', { type: 'button', class: 'button small', text: '编辑', onclick: () => openEditModal(row, refresh) }),
    el('button', { type: 'button', class: 'button small', text: '重置密码', onclick: () => openResetPasswordModal(row) }),
    el('button', {
      type: 'button',
      class: `button small${active ? ' danger' : ''}`,
      text: active ? '停用' : '启用',
      onclick: async () => {
        if (active) {
          const ok = await confirmDialog({
            title: `停用管理员 ${row.username}`,
            message: '停用后该账号的活动会话将立即失效，且无法继续登录。',
            confirmText: '确认停用',
            danger: true
          });
          if (!ok) return;
        }
        try {
          await api.updateAdmin(row.adminId, { status: active ? 'disabled' : 'active' });
          toast(active ? '已停用该管理员' : '已重新启用该管理员', 'ok');
          refresh();
        } catch (error) {
          toast(messageOf(error), 'error');
        }
      }
    }),
    el('button', {
      type: 'button',
      class: 'button small danger',
      text: '删除',
      disabled: isSelf,
      title: isSelf ? '无法删除当前登录账号' : '',
      onclick: async () => {
        const ok = await confirmDialog({
          title: `删除管理员 ${row.username}`,
          message: '删除后该账号无法恢复。请确认仍保留至少一个启用的超级管理员。',
          confirmText: '确认删除',
          danger: true
        });
        if (!ok) return;
        try {
          await api.deleteAdmin(row.adminId);
          toast('管理员已删除', 'ok');
          refresh();
        } catch (error) {
          toast(messageOf(error), 'error');
        }
      }
    })
  );
}
