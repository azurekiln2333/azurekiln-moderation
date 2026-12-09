// Safe DOM primitives. Every piece of operator/user data is inserted via
// `textContent`, never `innerHTML`, so keywords, report reasons, and review
// payloads can never inject markup. SVG icons are built with `createElementNS`.

const SVG_NS = 'http://www.w3.org/2000/svg';

// Square-capped, mitred glyphs on a 24px grid, drawn for this console.
const ICON_PATHS = {
  dashboard: ['M3.5 3.5h7v9h-7z', 'M13.5 3.5h7v5h-7z', 'M13.5 11.5h7v9h-7z', 'M3.5 15.5h7v5h-7z'],
  apps: ['M8.5 3v4.5', 'M15.5 3v4.5', 'M5 7.5h14V11a7 7 0 0 1-14 0z', 'M12 18v3.5'],
  dictionary: ['M3 4.5h18', 'M3 9.5h4.5', 'M16.5 9.5H21', 'M10 7.5h4v4h-4z', 'M3 14.5h18', 'M3 19.5h11'],
  shield: ['M12 2.8l8 3v6.4c0 4.6-3.2 7.8-8 9.3-4.8-1.5-8-4.7-8-9.3V5.8z', 'M8.6 12.1l2.4 2.4 4.4-4.7'],
  toggle: ['M6 3h12', 'M6 21h12', 'M7.5 3v3.5L12 12l-4.5 5.5V21', 'M16.5 3v3.5L12 12l4.5 5.5V21'],
  queue: ['M3 13.5L5.5 4h13l2.5 9.5V20H3z', 'M3 13.5h5.5l1 2.5h5l1-2.5H21'],
  flag: ['M5 21.5V3', 'M5 4h13.5l-3 4.5 3 4.5H5'],
  history: ['M3.6 12a8.4 8.4 0 1 0 2.5-6', 'M3.5 3v4.5H8', 'M12 7.5V12l3 2'],
  users: ['M9 11a3.75 3.75 0 1 0 0-7.5A3.75 3.75 0 0 0 9 11z', 'M2.5 21v-1.5A5.5 5.5 0 0 1 8 14h2a5.5 5.5 0 0 1 5.5 5.5V21', 'M15.5 3.8a3.75 3.75 0 0 1 0 6.9', 'M18.5 14.3a5.5 5.5 0 0 1 3 4.9V21'],
  settings: ['M3.5 6H12', 'M16 6h4.5', 'M3.5 12H7', 'M11 12h9.5', 'M3.5 18H14', 'M18 18h2.5', 'M12 4h4v4h-4z', 'M7 10h4v4H7z', 'M14 16h4v4h-4z'],
  menu: ['M3.5 6h17', 'M3.5 12h17', 'M3.5 18h10'],
  sun: ['M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9z', 'M12 2v2.5', 'M12 19.5V22', 'M2 12h2.5', 'M19.5 12H22', 'M4.9 4.9l1.8 1.8', 'M17.3 17.3l1.8 1.8', 'M4.9 19.1l1.8-1.8', 'M17.3 6.7l1.8-1.8'],
  moon: ['M20.5 14.2A8.6 8.6 0 1 1 9.8 3.5a7 7 0 0 0 10.7 10.7z'],
  key: ['M8 20.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9z', 'M11.3 12.7L20 4', 'M16.5 7.5l3 3', 'M13.8 10.2l2 2'],
  copy: ['M8.5 8.5h12v12h-12z', 'M15.5 5.5v-2h-12v12h2'],
  close: ['M5.5 5.5l13 13', 'M18.5 5.5l-13 13'],
  arrow: ['M3.5 12h16', 'M13.5 6l6 6-6 6'],
  lock: ['M5 10.5h14V21H5z', 'M8 10.5V7.5a4 4 0 0 1 8 0v3'],
  user: ['M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4 21v-1.5A5.5 5.5 0 0 1 9.5 14h5a5.5 5.5 0 0 1 5.5 5.5V21']
};

export function icon(name, size = 18) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'square');
  svg.setAttribute('stroke-linejoin', 'miter');
  svg.setAttribute('class', 'icon-svg');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICON_PATHS[name] ?? ICON_PATHS.apps) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = String(value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (key === 'value') node.value = value;
    else if (key === 'checked' || key === 'disabled' || key === 'hidden' || key === 'required' || key === 'selected' || key === 'readOnly') {
      node[key] = Boolean(value);
    } else node.setAttribute(key, String(value));
  }
  append(node, children);
  return node;
}

export function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node) {
  node.replaceChildren();
  return node;
}

export function field(label, input, hint, { span2 = false } = {}) {
  return el('label', { class: span2 ? 'span-2' : '' },
    el('span', { class: 'field-label', text: label }),
    input,
    hint ? el('span', { class: 'field-hint', text: hint }) : null
  );
}

export function checkboxField(title, description, input) {
  return el('label', { class: 'checkbox-row' },
    input,
    el('span', { class: 'checkbox-copy' },
      el('strong', { text: title }),
      description ? el('span', { text: description }) : null
    )
  );
}

export function table(columns, rows, { empty = '暂无数据' } = {}) {
  if (!rows || rows.length === 0) return el('p', { class: 'empty', text: empty });
  return el('div', { class: 'table-wrap' }, el('table', {},
    el('thead', {}, el('tr', {}, columns.map(column => el('th', { text: column.label })))),
    el('tbody', {}, rows.map(row => el('tr', {}, columns.map(column => el('td', {}, column.render(row))))))
  ));
}

export function badge(text, tone = '') {
  return el('span', { class: `badge${tone ? ' ' + tone : ''}`, text });
}

export function statCard(label, value, sub = '', tone = '') {
  return el('div', { class: `stat-card${tone ? ' tone-' + tone : ''}` },
    el('span', { class: 'stat-label', text: label }),
    el('span', { class: 'stat-value', text: String(value) }),
    sub ? el('span', { class: 'stat-sub', text: sub }) : null
  );
}

export function time(value) {
  if (!value) return el('span', { class: 'muted', text: '—' });
  return el('span', { class: 'small nowrap', title: String(value), text: formatTime(value) });
}

export function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const pad = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function toast(message, tone = '') {
  const host = document.getElementById('toasts');
  if (!host) return;
  const node = el('div', { class: `toast${tone ? ' ' + tone : ''}`, text: message });
  host.append(node);
  setTimeout(() => node.remove(), 5000);
}

export function alertBox(title, message, tone = 'info') {
  return el('div', { class: `alert ${tone}`, role: tone === 'error' ? 'alert' : 'status' },
    title ? el('strong', { text: title }) : null,
    el('p', { text: message })
  );
}

export function errorBox(message) {
  return alertBox('操作失败', message, 'error');
}

export async function copyText(text, okMessage = '已复制到剪贴板') {
  try {
    await navigator.clipboard.writeText(String(text));
    toast(okMessage, 'ok');
    return true;
  } catch {
    toast('复制失败，请手动选中复制', 'error');
    return false;
  }
}

export function copyBox(text, { label = '复制' } = {}) {
  return el('div', { class: 'copy-box' },
    el('code', { class: 'mono', text }),
    el('button', {
      type: 'button',
      class: 'button small',
      onclick: () => copyText(text)
    }, icon('copy', 14), label)
  );
}

/** Accessible modal dialog without using browser prompt/confirm popups. */
export function openModal({ title, body, footer = null, wide = false, onClose = null } = {}) {
  const root = document.getElementById('modal-root');
  if (!root) return { close() {} };
  clear(root);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    root.hidden = true;
    clear(root);
    onClose?.();
  };
  const onKey = event => {
    if (event.key === 'Escape') close();
  };

  const closeBtn = el('button', { type: 'button', class: 'icon-btn', 'aria-label': '关闭对话框', onclick: close }, icon('close', 16));
  const dialog = el('div', { class: `modal-dialog${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true' },
    el('div', { class: 'modal-header' }, el('h2', { text: title }), closeBtn),
    el('div', { class: 'modal-body' }, body),
    footer ? el('div', { class: 'modal-footer' }, footer) : null
  );

  root.onclick = event => {
    if (event.target === root) close();
  };
  document.addEventListener('keydown', onKey);
  root.append(dialog);
  root.hidden = false;
  return { close, dialog };
}

export function confirmDialog({ title = '确认操作', message, confirmText = '确认', danger = false } = {}) {
  return new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      modal.close();
      resolve(value);
    };
    const modal = openModal({
      title,
      body: el('p', { text: message }),
      footer: [
        el('button', { type: 'button', class: 'button', text: '取消', onclick: () => finish(false) }),
        el('button', {
          type: 'button',
          class: `button ${danger ? 'danger' : 'primary'}`,
          text: confirmText,
          onclick: () => finish(true)
        })
      ],
      onClose: () => {
        if (!settled) { settled = true; resolve(false); }
      }
    });
  });
}

export function confirmAction(message) {
  return window.confirm(message);
}
