// User reports: inspect details, review ordered handling timeline, and record outcomes.

import { el, clear, field, badge, time, toast, errorBox, table } from '../dom.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { listState, withQuery, pager, load, messageOf, cellText, pageHeader, cardHead, canWrite } from './common.js';

const STATUS_TABS = [
  ['open', '待受理'],
  ['accepted', '处理中'],
  ['resolved', '已解决'],
  ['rejected', '已驳回'],
  ['', '全部']
];

const STATUS_META = {
  open: ['待受理', 'warn'],
  accepted: ['处理中', 'accent'],
  resolved: ['已解决', 'ok'],
  rejected: ['已驳回', 'bad']
};

function statusBadge(status) {
  const [label, tone] = STATUS_META[status] ?? [status ?? '—', ''];
  return badge(label, tone);
}

function detailPanel(row, { writable, actorId, onChanged }) {
  const card = el('section', { class: 'card' },
    cardHead(`举报详情 · ${row.id}`, `${cellText(row.targetType)} / ${cellText(row.targetId)}`, statusBadge(row.status)),
    el('dl', { class: 'detail' },
      el('div', {}, el('dt', { text: '被举报目标' }), el('dd', { class: 'mono', text: `${cellText(row.targetType)} / ${cellText(row.targetId)}` })),
      el('div', {}, el('dt', { text: '举报人' }), el('dd', { text: cellText(row.reporterId) })),
      el('div', {}, el('dt', { text: '提交时间' }), el('dd', {}, time(row.createdAt))),
      el('div', {}, el('dt', { text: '最后更新' }), el('dd', {}, time(row.updatedAt)))
    ),
    el('div', { class: 'stack' },
      el('h3', { text: '举报理由' }),
      el('pre', { class: 'payload', text: cellText(row.reason) })
    )
  );

  const history = Array.isArray(row.history) ? row.history : [];
  card.append(
    el('h3', { text: '处理时间线' }),
    table([
      { label: '时间', render: event => time(event.createdAt) },
      { label: '状态', render: event => statusBadge(event.status) },
      { label: '处理人', render: event => cellText(event.actorId) },
      { label: '处理结论', render: event => cellText(event.result) }
    ], history, { empty: '尚无处理记录' })
  );

  if (writable && row.status !== 'resolved' && row.status !== 'rejected') {
    const statusSelect = el('select', {},
      el('option', { value: 'accepted', text: '受理（accepted）', selected: row.status === 'open' }),
      el('option', { value: 'resolved', text: '已解决（resolved，终态）', selected: row.status === 'accepted' }),
      el('option', { value: 'rejected', text: '驳回举报（rejected，终态）' })
    );
    const resultInput = el('input', { maxlength: '2000', placeholder: '请输入处理结论（1–2000 字符）', required: true });
    const feedback = el('div');
    const submit = el('button', { type: 'button', class: 'button primary', text: '提交处理记录' });

    submit.addEventListener('click', async () => {
      clear(feedback);
      if (!resultInput.value.trim()) {
        feedback.append(errorBox('请填写处理结论'));
        return;
      }
      submit.disabled = true;
      try {
        await api.handleReport(row.id, {
          status: statusSelect.value,
          result: resultInput.value.trim(),
          actorId: actorId || 'admin'
        });
        toast('已记录举报处理结果', 'ok');
        onChanged();
      } catch (error) {
        feedback.append(errorBox(messageOf(error)));
      } finally {
        submit.disabled = false;
      }
    });

    card.append(
      el('div', { class: 'stack' },
        el('h3', { text: '记录处理动作' }),
        el('div', { class: 'form-grid' },
          field('流转状态', statusSelect),
          field('处理结论', resultInput)
        ),
        feedback,
        el('div', { class: 'actions' }, submit)
      )
    );
  }
  return card;
}

export async function reportsView(main, { query, ctx }) {
  const state = listState(query, { status: 'open' });
  const writable = canWrite(ctx);

  await load(main, async container => {
    clear(container);
    const refresh = () => navigate(withQuery('/reports', state), { replace: true });

    const tabs = el('div', { class: 'tabs' },
      STATUS_TABS.map(([value, label]) => el('button', {
        type: 'button',
        class: `tab${state.status === value ? ' active' : ''}`,
        text: label,
        onclick: () => navigate(withQuery('/reports', { ...state, status: value, offset: 0 }))
      }))
    );

    const result = await api.listReports({
      limit: state.limit,
      offset: state.offset,
      status: state.status || undefined
    });
    const items = result.items ?? [];
    const detailHost = el('div');

    const open = async id => {
      clear(detailHost).append(el('div', { class: 'card' }, el('p', { class: 'muted', text: '正在加载举报详情…' })));
      try {
        const row = await api.getReport(id);
        clear(detailHost).append(detailPanel(row, {
          writable,
          actorId: ctx.session?.username,
          onChanged: refresh
        }));
        detailHost.scrollIntoView({ block: 'start' });
      } catch (error) {
        clear(detailHost).append(errorBox(messageOf(error)));
      }
    };

    container.append(
      pageHeader({
        eyebrow: `内容安全 · ${ctx.appId ?? ''}`,
        title: '用户举报处理',
        description: '记录举报受理与最终结论（保留至少 365 天）。实际内容下架由消费侧业务系统完成。'
      }),
      el('section', { class: 'card' },
        cardHead('举报列表', `共 ${result.total} 条记录`, tabs),
        table([
          { label: '提交时间', render: row => time(row.createdAt) },
          { label: '目标', render: row => el('span', { class: 'mono', text: `${cellText(row.targetType)} / ${cellText(row.targetId)}` }) },
          { label: '举报人', render: row => cellText(row.reporterId) },
          { label: '理由摘要', render: row => cellText(row.reason) },
          { label: '状态', render: row => statusBadge(row.status) },
          {
            label: '操作',
            render: row => el('button', {
              type: 'button',
              class: 'button small primary',
              text: row.status === 'resolved' || row.status === 'rejected' ? '查看' : '处理',
              onclick: () => open(row.id)
            })
          }
        ], items, { empty: '当前状态下没有举报记录' }),
        pager(result, offset => navigate(withQuery('/reports', { ...state, offset })))
      ),
      detailHost
    );
    return container;
  });
}
