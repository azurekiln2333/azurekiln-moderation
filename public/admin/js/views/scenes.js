// Per-scene pre-review policy: when enabled, content that passes automated checks
// enters the manual review queue and returns `decision: "review"`.

import { el, clear, badge, time, toast, errorBox, table } from '../dom.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { listState, withQuery, pager, load, messageOf, cellText, pageHeader, cardHead, canWrite } from './common.js';

const PRESET_SCENES = ['post', 'comment', 'profile_name', 'profile_description', 'avatar'];

function switchControl(row, writable, refresh) {
  const input = el('input', {
    type: 'checkbox',
    checked: row.preReview === true,
    disabled: !writable,
    'aria-label': `先审后发 ${row.scene}`
  });
  input.addEventListener('change', async () => {
    input.disabled = true;
    try {
      const result = await api.setScene(row.scene, { preReview: input.checked });
      const active = result?.preReview ?? input.checked;
      toast(`场景 ${row.scene} 已${active ? '开启先审后发' : '切换为直接发布'}`, 'ok');
      refresh();
    } catch (error) {
      input.checked = !input.checked;
      toast(messageOf(error), 'error');
    } finally {
      input.disabled = !writable;
    }
  });
  return el('label', { class: 'switch' }, input, el('span', { class: 'switch-track' }));
}

export async function scenesView(main, { query, ctx }) {
  const state = listState(query);
  const writable = canWrite(ctx);

  await load(main, async container => {
    clear(container);
    const refresh = () => navigate(withQuery('/scenes', state), { replace: true });
    const result = await api.listScenes({ limit: state.limit, offset: state.offset });
    const items = result.items ?? [];
    const enabledCount = items.filter(item => item.preReview).length;

    let addCard = null;
    if (writable) {
      const sceneInput = el('input', { required: true, maxlength: '64', placeholder: '例如 post、comment、profile_name' });
      const modeSelect = el('select', {},
        el('option', { value: 'true', text: '开启先审后发（进入人工队列）', selected: true }),
        el('option', { value: 'false', text: '关闭先审后发（机审通过即放行）' })
      );
      const submit = el('button', { type: 'submit', class: 'button primary', text: '保存策略' });
      const feedback = el('div');

      const form = el('form', { class: 'stack', novalidate: true },
        el('div', { class: 'inline' },
          el('label', { class: 'grow' }, el('span', { class: 'field-label', text: '场景标识（scene）' }), sceneInput),
          el('label', {}, el('span', { class: 'field-label', text: '审核模式' }), modeSelect),
          submit
        ),
        el('div', { class: 'actions' },
          el('span', { class: 'small muted', text: '常用场景快填：' }),
          ...PRESET_SCENES.map(name => el('button', {
            type: 'button',
            class: 'button small ghost',
            text: name,
            onclick: () => { sceneInput.value = name; sceneInput.focus(); }
          }))
        ),
        feedback
      );

      form.addEventListener('submit', async event => {
        event.preventDefault();
        clear(feedback);
        if (!sceneInput.value.trim()) {
          feedback.append(errorBox('请输入场景名'));
          return;
        }
        submit.disabled = true;
        try {
          await api.setScene(sceneInput.value.trim(), { preReview: modeSelect.value === 'true' });
          sceneInput.value = '';
          toast('场景策略已保存', 'ok');
          refresh();
        } catch (error) {
          feedback.append(errorBox(messageOf(error)));
        } finally {
          submit.disabled = false;
        }
      });

      addCard = el('section', { class: 'card' },
        cardHead('配置场景策略', '未显式配置的场景默认关闭先审后发。开启后，机审未拦截的内容会进入人工审核队列。'),
        form
      );
    }

    container.append(
      pageHeader({
        eyebrow: `内容安全 · ${ctx.appId ?? ''}`,
        title: '先审后发策略',
        description: `当前已配置 ${result.total} 个场景，本页 ${enabledCount} 个已开启先审后发。各应用的场景策略相互隔离。`
      }),
      addCard,
      el('section', { class: 'card' },
        cardHead('场景列表', `共 ${result.total} 个已配置场景`),
        table([
          { label: '场景标识', render: row => el('span', { class: 'mono', text: cellText(row.scene) }) },
          { label: '先审后发开关', render: row => switchControl(row, writable, refresh) },
          { label: '当前策略', render: row => row.preReview ? badge('先审后发', 'warn') : badge('直接放行', 'ok') },
          { label: '更新时间', render: row => time(row.updatedAt) }
        ], items, { empty: '还没有配置任何场景策略，默认全部直接放行' }),
        pager(result, offset => navigate(withQuery('/scenes', { ...state, offset })))
      )
    );
    return container;
  });
}
