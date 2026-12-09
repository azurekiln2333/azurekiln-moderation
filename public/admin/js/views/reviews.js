// Manual review queue: filter by status/scene, inspect payload safely, and resolve.

import { el, clear, field, badge, time, toast, errorBox, table } from '../dom.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { listState, withQuery, pager, load, messageOf, cellText, pageHeader, cardHead, canWrite } from './common.js';

const STATUS_TABS = [
  ['pending', '待审核'],
  ['approved', '已通过'],
  ['rejected', '已拒绝'],
  ['', '全部']
];

const STATUS_LABEL = {
  pending: ['待审核', 'warn'],
  approved: ['已通过', 'ok'],
  rejected: ['已拒绝', 'bad']
};

function statusBadge(status) {
  const [label, tone] = STATUS_LABEL[status] ?? [status ?? '—', ''];
  return badge(label, tone);
}

function detailPanel(item, { writable, actorId, onResolved }) {
  const card = el('section', { class: 'card' },
    cardHead(`审核项详情 · ${item.id}`, `${cellText(item.scene)} · ${cellText(item.kind)}`, statusBadge(item.status)),
    el('dl', { class: 'detail' },
      el('div', {}, el('dt', { text: '场景 / 类型' }), el('dd', { text: `${cellText(item.scene)} / ${cellText(item.kind)}` })),
      el('div', {}, el('dt', { text: '当前结论' }), el('dd', {}, badge(cellText(item.decision), item.decision === 'pass' ? 'ok' : item.decision === 'block' ? 'bad' : 'warn'))),
      el('div', {}, el('dt', { text: '提交时间' }), el('dd', {}, time(item.createdAt))),
      el('div', {}, el('dt', { text: '用户 / 目标' }), el('dd', { text: [item.userId, item.targetType, item.targetId].filter(Boolean).join(' · ') || '—' })),
      el('div', {}, el('dt', { text: '来源 IP' }), el('dd', { class: 'mono', text: cellText(item.ip) })),
      el('div', {}, el('dt', { text: '处理时间' }), el('dd', {}, time(item.resolvedAt)))
    )
  );

  if (item.payload !== undefined) {
    card.append(
      el('h3', { text: '提交内容（已纯文本转义）' }),
      el('pre', { class: 'payload', text: JSON.stringify(item.payload, null, 2) })
    );
  }

  if (item.status === 'pending' && writable) {
    const reasonInput = el('input', { maxlength: '1000', placeholder: '请输入审核决定理由（1–1000 字符）', required: true });
    const feedback = el('div');
    const passBtn = el('button', { type: 'button', class: 'button primary', text: '通过并放行（pass）' });
    const blockBtn = el('button', { type: 'button', class: 'button danger', text: '拒绝并拦截（block）' });

    const decide = async decision => {
      clear(feedback);
      if (!reasonInput.value.trim()) {
        feedback.append(errorBox('请填写处理理由'));
        return;
      }
      passBtn.disabled = true;
      blockBtn.disabled = true;
      try {
        await api.resolveReview(item.id, {
          decision,
          reason: reasonInput.value.trim(),
          actorId: actorId || 'admin'
        });
        toast(decision === 'pass' ? '审核已通过（放行）' : '审核已拒绝（拦截）', 'ok');
        onResolved();
      } catch (error) {
        feedback.append(errorBox(messageOf(error)));
        passBtn.disabled = false;
        blockBtn.disabled = false;
      }
    };

    passBtn.addEventListener('click', () => decide('pass'));
    blockBtn.addEventListener('click', () => decide('block'));

    card.append(
      el('div', { class: 'stack' },
        el('h3', { text: '人工审核结论' }),
        field('审核理由', reasonInput),
        feedback,
        el('div', { class: 'actions' }, passBtn, blockBtn)
      )
    );
  } else if (item.status !== 'pending') {
    card.append(el('p', {
      class: 'small muted',
      text: `已由 ${cellText(item.actorId)} 处理，理由：${cellText(item.reason)}`
    }));
  }
  return card;
}

export async function reviewsView(main, { query, ctx }) {
  const state = listState(query, { status: 'pending', scene: '' });
  const writable = canWrite(ctx);

  await load(main, async container => {
    clear(container);
    const refresh = () => navigate(withQuery('/reviews', state), { replace: true });

    const tabs = el('div', { class: 'tabs' },
      STATUS_TABS.map(([value, label]) => el('button', {
        type: 'button',
        class: `tab${state.status === value ? ' active' : ''}`,
        text: label,
        onclick: () => navigate(withQuery('/reviews', { ...state, status: value, offset: 0 }))
      }))
    );

    const sceneInput = el('input', { value: state.scene ?? '', maxlength: '64', placeholder: '按场景筛选' });
    const filterForm = el('form', { class: 'inline', role: 'search' },
      el('label', { class: 'grow' }, el('span', { class: 'field-label', text: '场景' }), sceneInput),
      el('button', { type: 'submit', class: 'button', text: '筛选' })
    );
    filterForm.addEventListener('submit', event => {
      event.preventDefault();
      navigate(withQuery('/reviews', { ...state, scene: sceneInput.value.trim(), offset: 0 }));
    });

    const result = await api.listReviews({
      limit: state.limit,
      offset: state.offset,
      status: state.status || undefined,
      scene: state.scene || undefined
    });
    const items = result.items ?? [];
    const detailHost = el('div');

    const open = async id => {
      clear(detailHost).append(el('div', { class: 'card' }, el('p', { class: 'muted', text: '正在加载审核详情…' })));
      try {
        const item = await api.getReview(id);
        clear(detailHost).append(detailPanel(item, {
          writable,
          actorId: ctx.session?.username,
          onResolved: refresh
        }));
        detailHost.scrollIntoView({ block: 'start' });
      } catch (error) {
        clear(detailHost).append(errorBox(messageOf(error)));
      }
    };

    container.append(
      pageHeader({
        eyebrow: `内容安全 · ${ctx.appId ?? ''}`,
        title: '人工审核队列',
        description: '处理先审后发或图片兜底进入队列的内容。业务方通过 /v1/reviews/:id 轮询最终决定。'
      }),
      el('section', { class: 'card' },
        cardHead('队列列表', `共 ${result.total} 条审核项`, tabs),
        filterForm,
        table([
          { label: '提交时间', render: row => time(row.createdAt) },
          { label: '场景', render: row => el('span', { class: 'mono', text: cellText(row.scene) }) },
          { label: '类型', render: row => badge(cellText(row.kind), 'accent') },
          { label: '用户 / 目标', render: row => cellText([row.userId, row.targetId].filter(Boolean).join(' · ')) },
          { label: '状态', render: row => statusBadge(row.status) },
          {
            label: '操作',
            render: row => el('button', {
              type: 'button',
              class: 'button small primary',
              text: row.status === 'pending' ? '审核' : '查看详情',
              onclick: () => open(row.id)
            })
          }
        ], items, { empty: '当前状态下没有审核项' }),
        pager(result, offset => navigate(withQuery('/reviews', { ...state, offset })))
      ),
      detailHost
    );
    return container;
  });
}
