// Login stage: the kiln gate. Rows of incoming user content drift left to right
// through a vertical gate. Before the gate every fragment looks the same; past it
// the fragment has been judged — passed fragments brighten, fragments held for
// review are marked in ochre, and blocked fragments come out redacted.
// Pure canvas, no data leaves the page; stops itself once the stage is detached.

const POOL = {
  pass: [
    '今天的更新很好用', '期待下一个版本', '感谢分享', '教程写得很清楚', '周末一起去看展吗', '已收藏',
    '第三章的推导有点问题', '排队两小时终于买到', '支持作者', '求原图', 'repo 已 star', '新头像不错',
    '明天见', '这家店的面很好吃', '楼主说得对', '下载链接在置顶', '#摄影', '@小林 看这个', '已提交 PR #482',
    'nice shot', 'see you tomorrow', 'LGTM', '晚安', '路过点赞', '这个配色好看', '请问几点开始', '附件已更新',
    '同问', '打卡 day 37', '字幕组辛苦了', 'build passed', '二刷了', '第一次来这里', '写得真好', '已私信作者授权',
    '这首歌单曲循环', '收到，谢谢', 'v2.4.1 修复了闪退', '赞同楼上', '猫猫好可爱'
  ],
  review: [
    '外链 https://t.cn/…', '联系方式见主页', '转发抽奖', 'IMG_2041.jpg', '私信细聊', '价格可议', '二维码见评论区'
  ],
  block: [
    '加V领取福利', '代开发票', '刷单日结', '私聊低价出号', '兼职月入过万', '博彩返水', '免费送会员 加群',
    'VX ak****88', '点击领取红包', '内部渠道 包过'
  ]
};

const FONT = '400 13px "JetBrains Mono", "Cascadia Mono", "SF Mono", Consolas, Menlo, "Microsoft YaHei UI", "PingFang SC", monospace';
const LINE = 34;
const GATE = 0.56;
const COLORS = {
  raw: 'rgba(226, 234, 248, 0.24)',
  pass: 'rgba(226, 234, 248, 0.7)',
  review: '#f2b95c',
  block: '#ff6b5e',
  rule: 'rgba(226, 234, 248, 0.045)',
  stage: '15, 14, 13'
};

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function nextKind() {
  const roll = Math.random();
  return roll < 0.085 ? 'block' : roll < 0.15 ? 'review' : 'pass';
}

export function mountStage(host) {
  const canvas = document.createElement('canvas');
  canvas.className = 'stage-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  host.prepend(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};

  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  const widths = new Map();
  let width = 0;
  let height = 0;
  let gateX = 0;
  let rows = [];
  let flashes = [];
  let frame = 0;
  let last = 0;
  let stopped = false;

  const measure = text => {
    let value = widths.get(text);
    if (value === undefined) {
      value = ctx.measureText(text).width;
      widths.set(text, value);
    }
    return value;
  };

  const makeToken = () => {
    const kind = nextKind();
    const text = pick(POOL[kind]);
    return { text, kind, w: measure(text), fired: false };
  };

  const fillRow = row => {
    // Tokens enter from the left edge; keep the row populated just beyond it.
    let leftmost = row.tokens.length ? row.tokens[0].x : width + 40;
    while (leftmost > -40) {
      const token = makeToken();
      leftmost -= token.w + row.gap();
      token.x = leftmost;
      token.fired = token.x + token.w > gateX;
      row.tokens.unshift(token);
    }
  };

  const layout = () => {
    const rect = host.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(1, Math.round(rect.width));
    height = Math.max(1, Math.round(rect.height));
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = FONT;
    ctx.textBaseline = 'middle';
    gateX = Math.round(width * GATE) + 0.5;
    host.style.setProperty('--gate', `${(GATE * 100).toFixed(1)}%`);

    const count = Math.max(3, Math.floor((height - 70) / LINE));
    const top = Math.round((height - (count - 1) * LINE) / 2) + 14;
    rows = Array.from({ length: count }, (_, index) => {
      const row = {
        y: top + index * LINE,
        speed: 13 + Math.random() * 20,
        tokens: [],
        gap: () => 30 + Math.random() * 42
      };
      fillRow(row);
      return row;
    });
    flashes = [];
  };

  const drawTokens = (side) => {
    for (const row of rows) {
      for (const token of row.tokens) {
        if (side === 'in') {
          if (token.x > gateX) continue;
          ctx.fillStyle = COLORS.raw;
          ctx.fillText(token.text, token.x, row.y);
          continue;
        }
        if (token.x + token.w < gateX) continue;
        if (token.kind === 'block') {
          ctx.fillStyle = COLORS.block;
          ctx.beginPath();
          if (typeof ctx.roundRect === 'function') ctx.roundRect(token.x - 3, row.y - 8, token.w + 6, 16, 3);
          else ctx.rect(token.x - 3, row.y - 8, token.w + 6, 16);
          ctx.fill();
        } else if (token.kind === 'review') {
          ctx.fillStyle = COLORS.review;
          ctx.fillText(token.text, token.x, row.y);
          ctx.fillRect(token.x, row.y + 10, token.w, 1.5);
        } else {
          ctx.fillStyle = COLORS.pass;
          ctx.fillText(token.text, token.x, row.y);
        }
      }
    }
  };

  const draw = now => {
    ctx.clearRect(0, 0, width, height);

    // Ruled lines under each row, like a ledger.
    ctx.fillStyle = COLORS.rule;
    for (const row of rows) ctx.fillRect(0, row.y + 15, width, 1);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, gateX, height);
    ctx.clip();
    drawTokens('in');
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(gateX, 0, width - gateX, height);
    ctx.clip();
    drawTokens('out');
    ctx.restore();

    // Heat rising off the gate.
    const heat = ctx.createLinearGradient(gateX - 90, 0, gateX, 0);
    heat.addColorStop(0, 'rgba(91, 147, 255, 0)');
    heat.addColorStop(1, 'rgba(91, 147, 255, 0.1)');
    ctx.fillStyle = heat;
    ctx.fillRect(gateX - 90, 0, 90, height);

    ctx.save();
    ctx.shadowColor = 'rgba(91, 147, 255, 0.9)';
    ctx.shadowBlur = 14;
    ctx.fillStyle = '#5b93ff';
    ctx.fillRect(gateX - 0.5, 0, 1.5, height);
    ctx.restore();

    // Each judgement leaves a short tick on the gate.
    flashes = flashes.filter(flash => now - flash.t < 900);
    for (const flash of flashes) {
      const life = 1 - (now - flash.t) / 900;
      ctx.globalAlpha = life;
      ctx.fillStyle = flash.kind === 'block' ? COLORS.block : flash.kind === 'review' ? COLORS.review : 'rgba(226, 234, 248, 0.9)';
      const reach = flash.kind === 'pass' ? 6 : 14;
      ctx.fillRect(gateX - reach, flash.y - 1, reach * 2, 2);
      ctx.globalAlpha = 1;
    }

    // Fade every edge into the stage colour.
    ctx.globalCompositeOperation = 'destination-out';
    const edges = [
      [0, 0, 70, 0, 0, 0, 70, height],
      [width, 0, width - 120, 0, width - 120, 0, 120, height],
      [0, 0, 0, 40, 0, 0, width, 40],
      [0, height, 0, height - 60, 0, height - 60, width, 60]
    ];
    for (const [x0, y0, x1, y1, rx, ry, rw, rh] of edges) {
      const fade = ctx.createLinearGradient(x0, y0, x1, y1);
      fade.addColorStop(0, 'rgba(0, 0, 0, 1)');
      fade.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = fade;
      ctx.fillRect(rx, ry, rw, rh);
    }
    ctx.globalCompositeOperation = 'source-over';
  };

  const step = (dt, now) => {
    for (const row of rows) {
      for (const token of row.tokens) {
        token.x += row.speed * dt;
        if (!token.fired && token.x + token.w >= gateX) {
          token.fired = true;
          flashes.push({ y: row.y, kind: token.kind, t: now });
        }
      }
      while (row.tokens.length && row.tokens[row.tokens.length - 1].x > width + 20) row.tokens.pop();
      fillRow(row);
    }
  };

  const tick = now => {
    if (stopped) return;
    if (!canvas.isConnected) { stop(); return; }
    const dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
    last = now;
    step(dt, now);
    draw(now);
    frame = window.requestAnimationFrame(tick);
  };

  const observer = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => { layout(); if (reduced) draw(0); })
    : null;

  function stop() {
    stopped = true;
    window.cancelAnimationFrame(frame);
    observer?.disconnect();
  }

  layout();
  observer?.observe(host);
  if (reduced) draw(0);
  else frame = window.requestAnimationFrame(tick);
  return stop;
}
