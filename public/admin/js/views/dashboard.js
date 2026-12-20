// Overview dashboard: tenant metrics, recent audit events, and the SDK integration snippet.
// Navigation lives in the sidebar only; this page carries no shortcut links.

import { el, clear, badge, statCard, table, time, copyText, icon } from '../dom.js';
import { api } from '../api.js';
import { load, pageHeader, cardHead, cellText } from './common.js';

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
        data.oidcEnabled ? `SSO 已启用（${data.oidcProviderName || 'OIDC'}）` : 'SSO 未启用',
        tenant && tenant.openReports > 0 ? 'warn' : '')
    );

    const recentAuditCard = el('section', { class: 'card' },
      cardHead('最近审计事件'),
      table([
        { label: '时间', render: row => time(row.createdAt) },
        { label: '动作', render: row => el('span', { class: 'mono nowrap', text: cellText(row.action) }) },
        { label: '操作人', render: row => cellText(row.actorId) },
        { label: '目标', render: row => el('span', { class: 'mono', text: cellText(row.targetId) }) },
        { label: '结果', render: row => row.decision ? badge(row.decision, DECISION_TONE[row.decision] ?? '') : '—' }
      ], tenant?.recentAudit ?? [], { empty: '当前应用尚无审计记录' })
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

    const integrationCard = el('section', { class: 'card' },
      cardHead('服务端接入示例',
        el('button', { type: 'button', class: 'button small', onclick: () => copyText(sdkSnippet, '已复制接入代码') },
          icon('copy', 14), '复制代码')),
      el('pre', { class: 'payload', text: sdkSnippet })
    );

    container.append(
      pageHeader({
        title: '控制台总览'
      }),
      kpis,
      recentAuditCard,
      integrationCard
    );
    return container;
  });
}
