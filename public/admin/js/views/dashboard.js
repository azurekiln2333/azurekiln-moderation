// Overview dashboard: service posture, active tenant metrics, pending review/report alerts,
// recent audit events, and quick SDK integration snippet.

import { el, clear, badge, statCard, table, time, copyText, icon } from '../dom.js';
import { api } from '../api.js';
import { load, pageHeader, cardHead, isSuper, cellText } from './common.js';

const DECISION_TONE = { pass: 'ok', block: 'bad', review: 'warn' };

export async function dashboardView(main, { ctx }) {
  await load(main, async container => {
    clear(container);
    const data = await api.dashboard({ appId: ctx.appId || undefined });
    const tenant = data.tenant;
    const baseUrl = data.publicOrigin || window.location.origin;

    const kpis = el('div', { class: 'kpi-grid' },
      statCard('接入应用', `${data.appsActive} / ${data.appsTotal}`, '启用中 / 全部应用', 'accent'),
      statCard('启用词条', tenant ? tenant.keywordsEnabled : '—',
        tenant ? `当前应用 ${tenant.appId}（总计 ${tenant.keywordsTotal}）` : '尚未创建接入应用', 'ok'),
      statCard('待人工审核', tenant ? tenant.pendingReviews : 0,
        tenant ? `先审后发场景：${tenant.scenesEnabled} 个` : '暂无队列',
        tenant && tenant.pendingReviews > 0 ? 'warn' : ''),
      statCard('待处理举报', tenant ? tenant.openReports : 0,
        data.oidcEnabled ? `SSO 已启用（${data.oidcProviderName || 'OIDC'}）` : 'SSO 未启用（可在系统设置中开启）',
        tenant && tenant.openReports > 0 ? 'warn' : '')
    );

    const pending = tenant ? tenant.pendingReviews : 0;
    const shortcuts = [
      ['#/reviews', '处理审核队列', pending > 0 ? `${pending} 条内容等待人工结论` : '队列已清空'],
      ['#/apps', '管理应用与密钥', '签发、轮换与吊销接入凭据'],
      ['#/keywords', '维护敏感词库', '按分类启停词条，批量导入导出'],
      ['#/ip-rules', '配置 IP 规则', '按地址或网段放行与封禁'],
      isSuper(ctx) ? ['#/settings', '系统与 AzureKiln SSO 设置', '运行参数与 OAuth2 / OIDC 单点登录'] : null
    ].filter(Boolean);

    const quickActions = el('section', { class: 'card' },
      cardHead('快捷入口', '高频运维与安全配置操作'),
      el('nav', { class: 'quick-list', 'aria-label': '快捷入口' },
        shortcuts.map(([href, label, hint]) => el('a', { class: 'quick-link', href },
          el('span', { class: 'quick-copy' }, el('strong', { text: label }), el('span', { text: hint })),
          icon('arrow', 16)
        ))
      ),
    );

    const fact = (label, value) => el('div', { class: 'fact' }, el('span', { class: 'fact-label', text: label }), value);
    const facts = el('section', { class: 'fact-grid', 'aria-label': '运行状态' },
      fact('服务版本', el('span', { class: 'mono', text: `v${data.version ?? '1.0.0'}` })),
      fact('数据存储引擎', badge('SQLite WAL · 配置与业务数据入库', 'ok')),
      fact('AzureKiln SSO 单点登录',
        data.oidcEnabled ? badge(`已启用 · ${data.oidcProviderName || 'OIDC'}`, 'ok') : badge('未启用')),
      fact('当前工作应用', tenant
        ? el('span', { class: 'mono', text: tenant.name ? `${tenant.name} (${tenant.appId})` : tenant.appId })
        : el('a', { href: '#/apps', text: '尚未创建应用，点击接入 →' }))
    );

    const sampleAppId = tenant?.appId || 'your-app-id';
    const sdkSnippet = [
      `import { ModerationClient } from '@azurekiln/moderation-client';`,
      '',
      `const moderation = new ModerationClient({`,
      `  baseUrl: '${baseUrl}',`,
      `  appId: '${sampleAppId}',`,
      `  apiKey: process.env.MODERATION_API_KEY,`,
      `  failClosed: true`,
      `});`,
      '',
      `const res = await moderation.checkText({ scene: 'post', text: '待检内容' });`
    ].join('\n');

    const integrationCard = el('section', { class: 'card card-fill' },
      cardHead('服务端接入示例', '所有业务接口保持 /v1/* 契约不变，在“应用与密钥”签发凭据即可接入。',
        el('button', { type: 'button', class: 'button small', onclick: () => copyText(sdkSnippet, '已复制接入代码') },
          icon('copy', 14), '复制代码')),
      el('pre', { class: 'payload', text: sdkSnippet })
    );

    const recentAuditCard = el('section', { class: 'card' },
      cardHead('最近审计事件', tenant ? `应用 ${tenant.appId} 最近 8 条审核与管理记录` : '创建应用后显示审计动态',
        el('a', { class: 'button small', href: '#/audit', text: '查看完整审计日志' })),
      table([
        { label: '时间', render: row => time(row.createdAt) },
        { label: '动作', render: row => el('span', { class: 'mono nowrap', text: cellText(row.action) }) },
        { label: '操作人', render: row => cellText(row.actorId) },
        { label: '目标', render: row => el('span', { class: 'mono', text: cellText(row.targetId) }) },
        { label: '结果', render: row => row.decision ? badge(row.decision, DECISION_TONE[row.decision] ?? '') : '—' }
      ], tenant?.recentAudit ?? [], { empty: '当前应用尚无审计记录' })
    );

    container.append(
      pageHeader({
        eyebrow: '控制台总览',
        title: '内容审核运行态势',
        description: '实时掌握接入应用、敏感词库、人工审核队列、举报处理与 SSO 登录状态。',
        actions: el('a', { class: 'button primary', href: '#/apps', text: '接入新应用' })
      }),
      kpis,
      el('div', { class: 'grid-2 stretch' }, quickActions, integrationCard),
      facts,
      recentAuditCard
    );
    return container;
  });
}
