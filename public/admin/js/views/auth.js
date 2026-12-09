// Initialisation, login (local password + AzureKiln OAuth2/OIDC SSO), and password change pages.

import { el, clear, field, alertBox, errorBox, copyBox, toast, icon } from '../dom.js';
import { api, refreshCsrf, setCsrfToken, ApiError } from '../api.js';
import { navigate } from '../router.js';
import { messageOf, pageHeader } from './common.js';
import { mountStage } from '../stage.js';

const SSO_ERROR_MESSAGES = {
  oidc_state: 'SSO 登录状态已过期或无效，请重新发起登录。',
  oidc_denied: 'SSO 登录已被取消或被身份提供方拒绝。',
  oidc_forbidden: '您的 SSO 账号不在允许登录的白名单内，或未具备管理员角色权限。',
  oidc_unlinked: '该 SSO 账号尚未关联本后台管理员，且未开启自动创建账号。请联系超级管理员在“管理员”中绑定邮箱。',
  oidc_disabled: '对应的后台管理员账号已被停用，请联系超级管理员处理。',
  oidc_conflict: '该邮箱已绑定到其他 SSO 身份主体，拒绝自动关联。请联系超级管理员核查。',
  oidc_upstream: '无法连接到 SSO 身份提供方，请稍后重试或改用本地管理员账号登录。',
  oidc: 'SSO 登录验证失败，请重试或改用本地管理员账号登录。'
};

const SVG_NS = 'http://www.w3.org/2000/svg';

const STAGE_SPEC = [
  ['01', '文本检测'],
  ['02', '图片审核'],
  ['03', 'IP 规则'],
  ['04', '先审后发'],
  ['05', '举报处理']
];

function brandMark() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'brand-mark');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.2');
  svg.setAttribute('stroke-linecap', 'square');
  svg.setAttribute('aria-hidden', 'true');
  for (const [d, ember] of [['M7 27V15.5a9 9 0 0 1 18 0V27'], ['M3 27h26'], ['M11.5 14.5h9'], ['M11.5 19h5.5', true], ['M11.5 23h9']]) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    if (ember) {
      path.setAttribute('class', 'mark-ember');
      path.setAttribute('stroke-width', '2.8');
      path.setAttribute('stroke-linecap', 'butt');
    }
    svg.append(path);
  }
  return svg;
}

// Split auth layout: the dark "kiln" stage on the left animates content passing a
// moderation gate; the panel on the right carries the actual form.
function authCard(title, subtitle, body, { step = '登录', code = 'AUTH' } = {}) {
  const field = el('div', { class: 'stage-field' },
    el('div', { class: 'stage-tag in' }, 'INPUT', el('b', { text: '待审内容' })),
    el('div', { class: 'stage-tag out' }, 'OUTPUT', el('b', { text: '审核结论' })),
    el('div', { class: 'stage-legend' },
      el('span', {}, el('i', { class: 'k-pass' }), '放行'),
      el('span', {}, el('i', { class: 'k-review' }), '人工复核'),
      el('span', {}, el('i', { class: 'k-block' }), '拦截')
    )
  );
  const stage = el('aside', { class: 'auth-stage', 'aria-hidden': 'true' },
    el('div', { class: 'stage-top' },
      el('div', { class: 'stage-brand' }, brandMark(), el('strong', { text: 'AzureKiln' }), el('span', { text: '独立内容审核服务' })),
      el('span', { class: 'stage-live', text: 'KILN GATE' })
    ),
    field,
    el('div', { class: 'stage-foot' },
      el('div', { class: 'stage-wordmark' }, 'Azure', el('em', { text: 'Kiln' })),
      el('div', { class: 'stage-spec' }, STAGE_SPEC.map(([index, label]) => el('span', {}, el('b', { text: index }), label)))
    )
  );
  const panel = el('section', { class: 'auth-panel' },
    el('div', { class: 'auth-panel-top' },
      el('span', { class: 'auth-step' }, el('b', { text: code }), step),
      el('span', { text: 'AzureKiln 管理控制台' })
    ),
    el('div', { class: 'auth-body' },
      el('h1', { text: title }),
      subtitle ? el('p', { class: 'lede', text: subtitle }) : null,
      el('div', { class: 'stack' }, body)
    ),
    el('div', { class: 'auth-panel-foot' },
      el('span', { text: '仅限授权管理员访问 · 所有操作写入审计日志' }),
      el('span', { text: 'noindex' })
    )
  );
  window.requestAnimationFrame(() => {
    if (field.isConnected) mountStage(field);
  });
  return el('div', { class: 'auth-layout' }, stage, panel);
}

function submitButton(text) {
  return el('button', { type: 'submit', class: 'button primary block' }, el('span', { text }), icon('arrow', 18));
}

export async function initView(main, { ctx } = {}) {
  clear(main).append(el('div', { class: 'boot-loader' }, el('span', { class: 'spinner' }), el('p', { class: 'muted', text: '正在检查初始化状态…' })));
  let status;
  try {
    status = await api.bootstrapStatus();
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      navigate('/login', { replace: true });
      return;
    }
    clear(main).append(errorBox(`无法读取初始化状态：${messageOf(error)}`));
    return;
  }

  if (!status || status.required !== true) {
    clear(main).append(authCard(
      '初始化已完成',
      '服务已经存在超级管理员账号，初始化入口已永久关闭。',
      el('a', { class: 'button primary block', href: '#/login' }, el('span', { text: '前往登录' }), icon('arrow', 18)),
      { step: '初始化', code: 'SETUP' }
    ));
    return;
  }

  const codeInput = el('input', {
    name: 'code',
    autocomplete: 'off',
    spellcheck: 'false',
    required: true,
    placeholder: 'XXXX-XXXX-XXXX（从服务启动日志中获取）'
  });
  const usernameInput = el('input', {
    name: 'username',
    autocomplete: 'username',
    required: true,
    minlength: '3',
    maxlength: '64',
    placeholder: '例如 admin 或 ops@example.cn'
  });
  const displayNameInput = el('input', {
    name: 'displayName',
    maxlength: '128',
    placeholder: '可选，用于界面显示'
  });
  const emailInput = el('input', {
    name: 'email',
    type: 'email',
    maxlength: '254',
    placeholder: '可选，填写后可直接绑定 AzureKiln SSO'
  });
  const passwordInput = el('input', {
    name: 'password',
    type: 'password',
    autocomplete: 'new-password',
    required: true,
    minlength: '12',
    placeholder: '至少 12 位强密码'
  });
  const confirmInput = el('input', {
    name: 'confirm',
    type: 'password',
    autocomplete: 'new-password',
    required: true,
    minlength: '12',
    placeholder: '再次输入密码'
  });
  const submit = submitButton('创建超级管理员并进入后台');
  const feedback = el('div');

  const form = el('form', { class: 'stack', novalidate: true },
    field('一次性初始化口令', codeInput, status.expiresAt ? `当前口令有效期至 ${new Date(status.expiresAt).toLocaleString()}` : '首次启动时打印在日志的 moderation.setup_code 事件中'),
    field('超级管理员用户名', usernameInput, '3–64 个字符，支持字母、数字及 . _ @ -'),
    field('显示名称（可选）', displayNameInput),
    field('管理员邮箱（可选）', emailInput, '后续启用 AzureKiln OAuth2 SSO 时按邮箱自动匹配绑定'),
    field('登录密码', passwordInput, '至少 12 位，服务端使用 scrypt 摘要存储'),
    field('确认登录密码', confirmInput),
    feedback,
    submit
  );

  form.addEventListener('submit', async event => {
    event.preventDefault();
    clear(feedback);
    if (codeInput.value.trim() === '') {
      feedback.append(errorBox('请填写一次性初始化口令'));
      return;
    }
    if (usernameInput.value.trim().length < 3) {
      feedback.append(errorBox('用户名长度至少为 3 个字符'));
      return;
    }
    if (passwordInput.value.length < 12) {
      feedback.append(errorBox('密码长度至少为 12 位'));
      return;
    }
    if (passwordInput.value !== confirmInput.value) {
      feedback.append(errorBox('两次输入的密码不一致'));
      return;
    }
    submit.disabled = true;
    try {
      const payload = {
        code: codeInput.value.trim(),
        username: usernameInput.value.trim(),
        password: passwordInput.value
      };
      if (displayNameInput.value.trim()) payload.displayName = displayNameInput.value.trim();
      if (emailInput.value.trim()) payload.email = emailInput.value.trim();
      const result = await api.bootstrap(payload);
      if (result?.csrfToken) setCsrfToken(result.csrfToken);
      else await refreshCsrf();
      if (ctx?.reloadSession) await ctx.reloadSession();
      toast('超级管理员已创建，欢迎进入控制台', 'ok');
      navigate('/dashboard', { replace: true });
    } catch (error) {
      feedback.append(errorBox(messageOf(error)));
    } finally {
      submit.disabled = false;
    }
  });

  clear(main).append(authCard(
    '初始化控制台',
    '首次启动需要从服务日志中获取一次性口令来创建超级管理员；创建后口令立即失效。',
    el('div', { class: 'stack' },
      copyBox('docker compose logs moderation | grep moderation.setup_code', { label: '复制命令' }),
      status.available === false
        ? alertBox('未检测到有效初始化口令', '请运行 node scripts/reset-admin.mjs --bootstrap 生成新的初始化口令。', 'warn')
        : null,
      form
    ),
    { step: '初始化', code: 'SETUP' }
  ));
}

export async function loginView(main, { query, ctx } = {}) {
  const next = query?.get('next');
  const ssoError = query?.get('error');

  // If the service has not been initialized yet, send the operator directly to /init.
  try {
    const setup = await api.bootstrapStatus();
    if (setup?.required === true) {
      navigate('/init', { replace: true });
      return;
    }
  } catch { /* fall through to login form */ }

  const usernameInput = el('input', {
    name: 'username',
    autocomplete: 'username',
    required: true,
    maxlength: '64',
    placeholder: '请输入管理员用户名'
  });
  const passwordInput = el('input', {
    name: 'password',
    type: 'password',
    autocomplete: 'current-password',
    required: true,
    placeholder: '请输入登录密码'
  });
  const submit = submitButton('使用本地账号登录');
  const feedback = el('div');
  const oidcHost = el('div');

  if (ssoError) {
    feedback.append(errorBox(SSO_ERROR_MESSAGES[ssoError] ?? SSO_ERROR_MESSAGES.oidc));
  }

  const form = el('form', { class: 'stack', novalidate: true },
    field('用户名', usernameInput),
    field('密码', passwordInput),
    feedback,
    submit
  );

  form.addEventListener('submit', async event => {
    event.preventDefault();
    clear(feedback);
    if (!usernameInput.value.trim() || !passwordInput.value) {
      feedback.append(errorBox('请输入用户名和密码'));
      return;
    }
    submit.disabled = true;
    try {
      const result = await api.login(usernameInput.value.trim(), passwordInput.value);
      if (result?.csrfToken) setCsrfToken(result.csrfToken);
      else await refreshCsrf();
      if (ctx?.reloadSession) await ctx.reloadSession();
      if (result?.admin?.mustChangePassword) {
        toast('账号要求修改初始密码后继续使用', 'warn');
        navigate('/password', { replace: true });
        return;
      }
      const target = next && next.startsWith('/') && !next.startsWith('/login') && !next.startsWith('/init')
        ? next : '/dashboard';
      navigate(target, { replace: true });
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) {
        feedback.append(errorBox('登录尝试过于频繁，请稍后再试'));
      } else {
        feedback.append(errorBox(messageOf(error)));
      }
      passwordInput.value = '';
      passwordInput.focus();
    } finally {
      submit.disabled = false;
    }
  });

  clear(main).append(authCard(
    '登录控制台',
    '所有接入应用、词库规则与运行参数均由本控制台统一管理。',
    el('div', { class: 'stack' }, oidcHost, form)
  ));

  // Query public `/admin/api/auth/config`: OIDC entry point only renders when enabled.
  try {
    const authConfig = await api.authConfig();
    const oidc = authConfig?.oidc;
    if (oidc && oidc.enabled === true && typeof oidc.loginUrl === 'string' && oidc.loginUrl.startsWith('/admin/')) {
      const loginHref = next && next.startsWith('/')
        ? `${oidc.loginUrl}?next=${encodeURIComponent(next)}`
        : oidc.loginUrl;
      const label = oidc.providerName ? `使用 ${oidc.providerName} 单点登录` : '使用 SSO 单点登录';
      oidcHost.append(
        el('a', { class: 'sso-btn', href: loginHref }, icon('key', 18), el('span', { text: label }), icon('arrow', 18)),
        oidc.issuer ? el('p', { class: 'sso-issuer', text: `身份源 ${oidc.issuer}` }) : null,
        el('div', { class: 'auth-divider', text: '或使用本地管理员密码' })
      );
    }
  } catch {
    // Public auth config failure does not block local login.
  }
}

export async function passwordView(main, { ctx } = {}) {
  const currentInput = el('input', { name: 'currentPassword', type: 'password', autocomplete: 'current-password', required: true });
  const nextInput = el('input', { name: 'newPassword', type: 'password', autocomplete: 'new-password', required: true, minlength: '12' });
  const confirmInput = el('input', { name: 'confirm', type: 'password', autocomplete: 'new-password', required: true, minlength: '12' });
  const submit = el('button', { type: 'submit', class: 'button primary', text: '更新密码' });
  const feedback = el('div');

  const form = el('form', { class: 'stack', novalidate: true },
    field('当前密码', currentInput),
    field('新密码（至少 12 位）', nextInput, '更新密码后将自动撤销您其他设备上的活动会话'),
    field('确认新密码', confirmInput),
    feedback,
    el('div', { class: 'actions' },
      submit,
      el('a', { class: 'button', href: '#/dashboard', text: '返回总览' })
    )
  );

  form.addEventListener('submit', async event => {
    event.preventDefault();
    clear(feedback);
    if (nextInput.value.length < 12) {
      feedback.append(errorBox('新密码长度至少为 12 位'));
      return;
    }
    if (nextInput.value !== confirmInput.value) {
      feedback.append(errorBox('两次输入的新密码不一致'));
      return;
    }
    submit.disabled = true;
    try {
      await api.changePassword({ currentPassword: currentInput.value, newPassword: nextInput.value });
      if (ctx?.reloadSession) await ctx.reloadSession();
      toast('登录密码已更新，其他设备会话已注销', 'ok');
      navigate('/dashboard', { replace: true });
    } catch (error) {
      feedback.append(errorBox(messageOf(error)));
    } finally {
      submit.disabled = false;
    }
  });

  clear(main).append(
    pageHeader({ eyebrow: '账号安全', title: '修改登录密码', description: '管理员密码至少 12 位，服务端仅保存 scrypt 散列值。' }),
    el('section', { class: 'card' }, form)
  );
}
