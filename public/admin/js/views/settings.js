// System runtime settings & AzureKiln OAuth2 / OIDC SSO configuration (super only).
// Replaces non-deployment environment variables: everything here is persisted in SQLite
// and takes effect immediately without restarting the service.

import { el, clear, field, checkboxField, badge, alertBox, errorBox, copyBox, toast, confirmDialog, time } from '../dom.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { load, messageOf, pageHeader, cardHead, formatDurationMs } from './common.js';

export async function settingsView(main, { ctx }) {
  await load(main, async container => {
    clear(container);
    const [sys, oidc] = await Promise.all([api.getSystemSettings(), api.getOidc()]);

    const callbackUri = oidc.callbackUrl || sys.effectiveCallbackUrl || `${window.location.origin}/admin/api/auth/oidc/callback`;

    // ---- Card 1: System runtime settings (SQLite-backed) ------------------
    const originInput = el('input', {
      value: sys.publicOrigin ?? '',
      placeholder: '例如 https://moderation.example.cn（留空则自动按请求 Host / X-Forwarded-Proto 推断）'
    });
    const keyGraceMinInput = el('input', {
      type: 'number',
      min: '1',
      max: '10080',
      step: '1',
      value: String(Math.round(sys.keyGraceMs / 60_000))
    });
    const sessionTtlHourInput = el('input', {
      type: 'number',
      min: '0.25',
      max: '720',
      step: '0.25',
      value: String(Math.round((sys.sessionTtlMs / 3_600_000) * 100) / 100)
    });
    const sessionIdleMinInput = el('input', {
      type: 'number',
      min: '5',
      max: '10080',
      step: '1',
      value: String(Math.round(sys.sessionIdleMs / 60_000))
    });
    const sysFeedback = el('div');
    const sysSubmit = el('button', { type: 'submit', class: 'button primary', text: '保存运行参数' });

    const sysForm = el('form', { class: 'stack', novalidate: true },
      el('div', { class: 'form-grid' },
        field('对外访问源（Public Origin）', originInput,
          '用于反向代理后的 Origin CSRF 校验与 SSO 回调地址生成。非本机回环地址须使用 HTTPS，不可包含路径。', { span2: true }),
        field('密钥轮换宽限期（分钟）', keyGraceMinInput,
          `当前：${formatDurationMs(sys.keyGraceMs)}（范围 1 分钟 – 7 天）`),
        field('会话绝对有效期（小时）', sessionTtlHourInput,
          `当前：${formatDurationMs(sys.sessionTtlMs)}（范围 0.25 – 720 小时）`),
        field('会话空闲超时（分钟）', sessionIdleMinInput,
          `当前：${formatDurationMs(sys.sessionIdleMs)}（范围 5 分钟 – 7 天，且不超过绝对有效期）`)
      ),
      sysFeedback,
      el('div', { class: 'actions' },
        sysSubmit,
        el('button', {
          type: 'button',
          class: 'button',
          text: '恢复默认时长',
          onclick: () => {
            keyGraceMinInput.value = '60';
            sessionTtlHourInput.value = '12';
            sessionIdleMinInput.value = '30';
          }
        }),
        sys.updatedAt ? el('span', { class: 'small muted' }, '上次保存：', time(sys.updatedAt)) : null
      )
    );

    sysForm.addEventListener('submit', async event => {
      event.preventDefault();
      clear(sysFeedback);
      const graceMs = Math.round(Number(keyGraceMinInput.value) * 60_000);
      const ttlMs = Math.round(Number(sessionTtlHourInput.value) * 3_600_000);
      const idleMs = Math.round(Number(sessionIdleMinInput.value) * 60_000);
      if (!Number.isSafeInteger(graceMs) || !Number.isSafeInteger(ttlMs) || !Number.isSafeInteger(idleMs)) {
        sysFeedback.append(errorBox('请输入有效的数值时长'));
        return;
      }
      sysSubmit.disabled = true;
      try {
        await api.setSystemSettings({
          publicOrigin: originInput.value.trim() || null,
          keyGraceMs: graceMs,
          sessionTtlMs: ttlMs,
          sessionIdleMs: idleMs
        });
        toast('系统运行参数已保存到数据库并立即生效', 'ok');
        navigate('/settings', { replace: true });
      } catch (error) {
        sysFeedback.append(errorBox(messageOf(error)));
      } finally {
        sysSubmit.disabled = false;
      }
    });

    const runtimeCard = el('section', { class: 'card' },
      cardHead('系统运行参数', '环境变量仅保留 HOST、PORT(15162)、MODERATION_DB_PATH 等部署参数；业务与安全参数均存于数据库并即时生效。'),
      sysForm
    );

    // ---- Card 2: AzureKiln OAuth2 / OIDC SSO ------------------------------
    const enabledInput = el('input', { type: 'checkbox', checked: oidc.enabled === true });
    const providerNameInput = el('input', {
      value: oidc.providerName || 'AzureKiln SSO',
      maxlength: '64',
      placeholder: '例如 AzureKiln SSO'
    });
    const issuerInput = el('input', {
      value: oidc.issuer ?? '',
      maxlength: '512',
      placeholder: '例如 https://sso.example.cn 或本地开发 http://127.0.0.1:10493'
    });
    const clientIdInput = el('input', {
      value: oidc.clientId ?? '',
      maxlength: '128',
      placeholder: '在 AzureKiln OAuth2 管理中心注册的 Client ID'
    });
    const clientSecretInput = el('input', {
      type: 'password',
      autocomplete: 'new-password',
      maxlength: '512',
      placeholder: oidc.clientSecretSet ? '已保存在数据库（留空保持不变）' : '在 AzureKiln OAuth2 创建的 Client Secret（生产需 ≥ 32 字节）'
    });
    const tokenAuthSelect = el('select', {},
      el('option', { value: 'client_secret_basic', text: 'HTTP Basic（client_secret_basic，推荐）', selected: (oidc.tokenAuthMethod ?? 'client_secret_basic') === 'client_secret_basic' }),
      el('option', { value: 'client_secret_post', text: '表单 Body（client_secret_post）', selected: oidc.tokenAuthMethod === 'client_secret_post' })
    );
    const scopesInput = el('input', {
      value: oidc.scopes || 'openid profile email',
      maxlength: '256',
      placeholder: 'openid profile email 或 openid profile email roles'
    });
    const allowedEmailsInput = el('textarea', {
      placeholder: '每行或用逗号分隔，例如：\nadmin@example.cn\n@azurekiln.cn\n（若仅靠 AzureKiln 管理员角色鉴权，可留空并勾选下方“仅允许 SSO 管理员角色”）',
      value: Array.isArray(oidc.allowedEmails) ? oidc.allowedEmails.join('\n') : ''
    });
    const requireAdminRoleInput = el('input', { type: 'checkbox', checked: oidc.requireAdminRole === true });
    const autoProvisionInput = el('input', { type: 'checkbox', checked: oidc.autoProvision === true });
    const defaultRoleSelect = el('select', {},
      el('option', { value: 'admin', text: '管理员（admin）', selected: (oidc.defaultRole ?? 'admin') === 'admin' }),
      el('option', { value: 'viewer', text: '只读观察员（viewer）', selected: oidc.defaultRole === 'viewer' }),
      el('option', { value: 'super', text: '超级管理员（super）', selected: oidc.defaultRole === 'super' })
    );

    const testResultHost = el('div');
    const oidcFeedback = el('div');
    const testBtn = el('button', { type: 'button', class: 'button', text: '测试发现端点与 JWKS' });
    const saveOidcBtn = el('button', { type: 'submit', class: 'button primary', text: '保存 SSO 配置' });
    const clearOidcBtn = el('button', {
      type: 'button',
      class: 'button danger',
      text: '清除 SSO 配置',
      disabled: !oidc.configurable
    });

    const presetBtn = el('button', {
      type: 'button',
      class: 'button small',
      text: '填充 AzureKiln OAuth2 推荐项',
      onclick: () => {
        providerNameInput.value = 'AzureKiln SSO';
        if (!issuerInput.value.trim()) issuerInput.value = 'https://sso.example.cn';
        tokenAuthSelect.value = 'client_secret_basic';
        scopesInput.value = 'openid profile email roles';
        requireAdminRoleInput.checked = true;
        autoProvisionInput.checked = true;
        defaultRoleSelect.value = 'admin';
        toast('已填充 AzureKiln OAuth2 推荐配置，请补充实际 Issuer、Client ID 与 Secret', 'ok');
      }
    });

    testBtn.addEventListener('click', async () => {
      clear(testResultHost);
      clear(oidcFeedback);
      const issuer = issuerInput.value.trim();
      if (!issuer) {
        oidcFeedback.append(errorBox('请先填写 OIDC Issuer 地址再测试连接'));
        return;
      }
      testBtn.disabled = true;
      try {
        const res = await api.testOidc({ issuer });
        testResultHost.append(
          el('div', { class: 'alert ok stack' },
            el('strong', { text: '发现文档与签名公钥探测成功' }),
            el('div', { class: 'small mono', text: `Issuer: ${res.issuer}` }),
            el('div', { class: 'small mono', text: `Authorize: ${res.authorizationEndpoint}` }),
            el('div', { class: 'small mono', text: `Token: ${res.tokenEndpoint}` }),
            res.userinfoEndpoint ? el('div', { class: 'small mono', text: `UserInfo: ${res.userinfoEndpoint}` }) : null,
            res.jwksUri ? el('div', { class: 'small mono', text: `JWKS: ${res.jwksUri}（检测到 ${res.jwksKeyCount ?? 0} 把 RS/ES 公钥）` }) : null,
            el('div', { class: 'actions' },
              badge(res.pkceS256Supported ? '支持 PKCE S256' : '未声明 PKCE S256', res.pkceS256Supported ? 'ok' : 'warn'),
              res.rolesScopeSupported ? badge('支持 AzureKiln roles scope', 'accent') : null
            )
          )
        );
      } catch (error) {
        testResultHost.append(errorBox(`连接探测失败：${messageOf(error)}`));
      } finally {
        testBtn.disabled = false;
      }
    });

    clearOidcBtn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: '清除 SSO / OIDC 配置',
        message: '清除后登录页将立即隐藏 SSO 登录入口，仅保留本地管理员密码登录。已绑定的本地账号不受影响。',
        confirmText: '确认清除',
        danger: true
      });
      if (!ok) return;
      try {
        await api.deleteOidc();
        toast('已清除 SSO 配置', 'ok');
        navigate('/settings', { replace: true });
      } catch (error) {
        toast(messageOf(error), 'error');
      }
    });

    const oidcForm = el('form', { class: 'stack', novalidate: true },
      el('div', { class: 'stack' },
        el('span', { class: 'field-label', text: '本服务回调地址（请在 AzureKiln OAuth2「应用管理」中精确填入此 Redirect URI）' }),
        copyBox(callbackUri, { label: '复制回调地址' })
      ),
      alertBox(
        'AzureKiln OAuth2 兼容要点',
        '在 azurekiln-oauth2 管理中心新建客户端：1) 回调地址填上方 Redirect URI；2) 保持 S256 PKCE 开启；3) 勾选 openid、profile、email（如需按网关管理员角色鉴权请同时勾选 roles）；4) 将 Client ID 与 ≥32 字节的 Client Secret 填入下方。验证阶段会自动校验 RS256 JWKS 签名、nonce 与邮箱验证状态。',
        'info'
      ),
      checkboxField('启用 SSO 单点登录', '关闭时登录页不暴露任何 SSO 入口，/admin/api/auth/oidc/start 返回 404。', enabledInput),
      el('div', { class: 'form-grid' },
        field('登录按钮名称', providerNameInput, '展示在登录页按钮上，如“使用 AzureKiln SSO 单点登录”'),
        field('OIDC Issuer 地址', issuerInput, '服务将自动拉取 /.well-known/openid-configuration 与 /.well-known/jwks.json'),
        field('Client ID', clientIdInput),
        field('Client Secret', clientSecretInput, oidc.clientSecretSet ? '当前已存储密钥，不修改请留空' : '仅服务端保存，绝不回显给浏览器'),
        field('Token 认证方式', tokenAuthSelect, 'azurekiln-oauth2 同时支持 Basic 与 Post，禁止同时发送'),
        field('请求 Scopes', scopesInput, '必须包含 openid；使用角色鉴权时请加入 roles'),
        field('允许登录的邮箱或域名白名单', allowedEmailsInput, '支持精确邮箱（alice@example.cn）或域名后缀（@example.cn）；与下方管理员角色可同时启用', { span2: true })
      ),
      checkboxField(
        '仅允许 SSO 管理员角色登录（兼容 azurekiln-oauth2 roles scope）',
        '开启后要求 ID Token / UserInfo 中的 role === "admin" 或 isAdmin === true，普通注册用户即使通过认证也会被拒绝。',
        requireAdminRoleInput
      ),
      checkboxField(
        '首次 SSO 登录自动创建后台管理员账号（JIT 开通）',
        '开启后，通过白名单/角色校验但尚未在本地建号的 SSO 用户将自动创建对应后台账号并永久绑定 OIDC sub；关闭则须提前在“管理员”中配置相同邮箱。',
        autoProvisionInput
      ),
      field('自动创建账号默认角色', defaultRoleSelect, '仅在开启上方 JIT 自动创建时生效'),
      testResultHost,
      oidcFeedback,
      el('div', { class: 'actions' }, saveOidcBtn, testBtn, clearOidcBtn)
    );

    oidcForm.addEventListener('submit', async event => {
      event.preventDefault();
      clear(oidcFeedback);
      if (!clientIdInput.value.trim()) {
        oidcFeedback.append(errorBox('请填写 Client ID'));
        return;
      }
      saveOidcBtn.disabled = true;
      try {
        const body = {
          enabled: enabledInput.checked,
          providerName: providerNameInput.value.trim() || 'AzureKiln SSO',
          issuer: issuerInput.value.trim() || null,
          clientId: clientIdInput.value.trim(),
          tokenAuthMethod: tokenAuthSelect.value,
          scopes: scopesInput.value.trim() || 'openid profile email',
          allowedEmails: allowedEmailsInput.value.trim(),
          requireAdminRole: requireAdminRoleInput.checked,
          autoProvision: autoProvisionInput.checked,
          defaultRole: defaultRoleSelect.value
        };
        if (clientSecretInput.value !== '') {
          body.clientSecret = clientSecretInput.value;
        }
        await api.setOidc(body);
        toast(enabledInput.checked ? 'SSO 配置已保存并生效' : 'SSO 配置已保存（当前未启用）', 'ok');
        navigate('/settings', { replace: true });
      } catch (error) {
        oidcFeedback.append(errorBox(messageOf(error)));
      } finally {
        saveOidcBtn.disabled = false;
      }
    });

    const oidcCard = el('section', { class: 'card' },
      cardHead(
        'AzureKiln OAuth2 / OIDC 单点登录',
        oidc.enabled ? `当前已启用 · ${oidc.issuer}` : '未启用（当前仅允许本地管理员密码登录）',
        el('div', { class: 'actions' },
          oidc.enabled ? badge('已启用', 'ok') : badge('未启用'),
          presetBtn
        )
      ),
      oidcForm
    );

    container.append(
      pageHeader({
        eyebrow: '系统与权限',
        title: '系统与 SSO 设置',
        description: '所有运行参数与 AzureKiln OAuth2 SSO 凭据统一持久化在 SQLite 数据库中，无需修改 .env 或重启容器。'
      }),
      runtimeCard,
      oidcCard
    );
    return container;
  });
}
