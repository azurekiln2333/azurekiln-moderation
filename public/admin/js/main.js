// Console entry point: manages session state, theme, sidebar/drawer,
// global tenant switcher, account dropdown, and route dispatch.

import { el, clear, toast, errorBox, icon, confirmDialog } from './dom.js';
import { api, refreshCsrf, setCsrfToken, setCurrentApp, ApiError } from './api.js';
import { route, setNotFound, setNavigateHook, start, navigate, highlightNav, render, currentPath } from './router.js';
import { initView, loginView, passwordView } from './views/auth.js';
import { dashboardView } from './views/dashboard.js';
import { appsView } from './views/apps.js';
import { keywordsView } from './views/keywords.js';
import { ipRulesView } from './views/ip-rules.js';
import { scenesView } from './views/scenes.js';
import { reviewsView } from './views/reviews.js';
import { reportsView } from './views/reports.js';
import { auditView } from './views/audit.js';
import { adminsView } from './views/admins.js';
import { settingsView } from './views/settings.js';
import { ROLE_LABELS } from './views/common.js';

const THEME_PREF = 'moderation_ui_theme';
const SIDEBAR_PREF = 'moderation_ui_sidebar';

const PUBLIC_ONLY = new Set(['/login', '/init']);
const TENANT_PAGES = new Set(['/keywords', '/ip-rules', '/scenes', '/reviews', '/reports', '/audit']);
const SUPER_PAGES = new Set(['/admins', '/settings']);

const pages = [
  ['/dashboard', dashboardView, '控制台总览', '总览'],
  ['/apps', appsView, '应用与密钥', '接入管理'],
  ['/keywords', keywordsView, '敏感词库', '内容安全'],
  ['/ip-rules', ipRulesView, 'IP 规则', '内容安全'],
  ['/scenes', scenesView, '先审后发', '内容安全'],
  ['/reviews', reviewsView, '审核队列', '内容安全'],
  ['/reports', reportsView, '用户举报', '内容安全'],
  ['/audit', auditView, '审计日志', '内容安全'],
  ['/admins', adminsView, '管理员', '系统与权限'],
  ['/settings', settingsView, '系统与 SSO 设置', '系统与权限']
];

const shell = {
  session: null,
  appId: null,
  ctx: {}
};

function rebuildCtx() {
  const apps = Array.isArray(shell.session?.apps) ? shell.session.apps : [];
  const app = apps.find(item => (item.appId ?? item.id) === shell.appId) ?? null;
  shell.ctx = {
    appId: shell.appId,
    app,
    session: shell.session,
    reloadSession,
    selectApp
  };
}

function setMode(authenticated) {
  const appEl = document.getElementById('app');
  const sidebar = document.getElementById('sidebar');
  const topbar = document.getElementById('topbar');
  if (appEl) appEl.dataset.mode = authenticated ? 'console' : 'auth';
  if (sidebar) sidebar.hidden = !authenticated;
  if (topbar) topbar.hidden = !authenticated;
  if (!authenticated) closeMobileDrawer();
}

function applySidebarIcons() {
  for (const item of document.querySelectorAll('.nav-item[data-icon]')) {
    const slot = item.querySelector('.nav-icon');
    if (slot) clear(slot).append(icon(item.dataset.icon, 18));
  }
  const toggleBtn = document.getElementById('sidebar-toggle');
  if (toggleBtn) clear(toggleBtn).append(icon('menu', 18));
}

function applyTheme(mode) {
  const resolved = mode === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', resolved);
  const btn = document.getElementById('theme-toggle');
  if (btn) {
    clear(btn).append(icon(resolved === 'dark' ? 'sun' : 'moon', 18));
    btn.title = resolved === 'dark' ? '切换为浅色主题' : '切换为深色主题';
  }
}

function initTheme() {
  let saved = null;
  try { saved = window.localStorage.getItem(THEME_PREF); } catch { saved = null; }
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
  applyTheme(saved || (prefersDark ? 'dark' : 'light'));
  const btn = document.getElementById('theme-toggle');
  if (btn) {
    btn.addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      try { window.localStorage.setItem(THEME_PREF, next); } catch { /* ignore storage errors */ }
    });
  }
}

function closeMobileDrawer() {
  document.body.classList.remove('sidebar-open');
  const overlay = document.getElementById('sidebar-overlay');
  if (overlay) overlay.hidden = true;
}

function initSidebarControls() {
  let collapsed = false;
  try { collapsed = window.localStorage.getItem(SIDEBAR_PREF) === '1'; } catch { collapsed = false; }
  document.body.classList.toggle('sidebar-collapsed', collapsed);

  const toggleBtn = document.getElementById('sidebar-toggle');
  const overlay = document.getElementById('sidebar-overlay');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      if (window.matchMedia('(max-width: 900px)').matches) {
        const opening = !document.body.classList.contains('sidebar-open');
        document.body.classList.toggle('sidebar-open', opening);
        if (overlay) overlay.hidden = !opening;
        return;
      }
      const next = !document.body.classList.contains('sidebar-collapsed');
      document.body.classList.toggle('sidebar-collapsed', next);
      try { window.localStorage.setItem(SIDEBAR_PREF, next ? '1' : '0'); } catch { /* ignore */ }
    });
  }
  if (overlay) overlay.addEventListener('click', closeMobileDrawer);
  for (const link of document.querySelectorAll('.sidebar-nav a')) {
    link.addEventListener('click', closeMobileDrawer);
  }
}

function initAccountDropdown() {
  const trigger = document.getElementById('account-trigger');
  const dropdown = document.getElementById('account-dropdown');
  const menu = document.getElementById('account-menu');
  if (!trigger || !dropdown || !menu) return;

  const close = () => {
    dropdown.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  };
  trigger.addEventListener('click', event => {
    event.stopPropagation();
    const opening = dropdown.hidden;
    dropdown.hidden = !opening;
    trigger.setAttribute('aria-expanded', opening ? 'true' : 'false');
  });
  document.addEventListener('click', event => {
    if (!menu.contains(event.target)) close();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') close();
  });
  dropdown.addEventListener('click', close);
}

function syncChrome() {
  const session = shell.session;
  const switcher = document.getElementById('app-switcher');
  const selector = document.getElementById('app-select');
  const systemGroup = document.getElementById('nav-group-system');

  if (!session) {
    setMode(false);
    if (switcher) switcher.hidden = true;
    if (systemGroup) systemGroup.hidden = true;
    rebuildCtx();
    return;
  }

  const displayName = session.displayName || session.username || '管理员';
  const roleLabel = ROLE_LABELS[session.role]?.[0] ?? session.role ?? '管理员';
  const initial = String(displayName).trim().charAt(0).toUpperCase() || 'A';

  const avatar = document.getElementById('account-avatar');
  const who = document.getElementById('whoami');
  const roleEl = document.getElementById('account-role');
  const dropName = document.getElementById('dropdown-name');
  const dropEmail = document.getElementById('dropdown-email');

  if (avatar) avatar.textContent = initial;
  if (who) who.textContent = displayName;
  if (roleEl) roleEl.textContent = roleLabel;
  if (dropName) dropName.textContent = `${displayName} (${session.username ?? ''})`;
  if (dropEmail) dropEmail.textContent = session.email || roleLabel;
  if (systemGroup) systemGroup.hidden = session.role !== 'super';

  const apps = Array.isArray(session.apps) ? session.apps : [];
  if (shell.appId && !apps.some(item => (item.appId ?? item.id) === shell.appId)) {
    shell.appId = apps[0]?.appId ?? apps[0]?.id ?? null;
  } else if (!shell.appId && apps.length > 0) {
    shell.appId = apps[0].appId ?? apps[0].id;
  }

  if (selector && switcher) {
    if (apps.length > 0) {
      clear(selector);
      for (const app of apps) {
        const id = app.appId ?? app.id;
        selector.append(el('option', {
          value: id,
          text: app.name ? `${app.name} (${id})` : String(id),
          selected: id === shell.appId
        }));
      }
      switcher.hidden = false;
    } else {
      switcher.hidden = true;
    }
  }

  setCurrentApp(shell.appId);
  rebuildCtx();
}

async function refreshBadges() {
  if (!shell.session) return;
  try {
    const data = await api.dashboard({ appId: shell.appId || undefined });
    const ver = document.getElementById('sidebar-version');
    if (ver && data.version) ver.textContent = `AzureKiln v${data.version}`;
    const reviewsBadge = document.getElementById('badge-reviews');
    const reportsBadge = document.getElementById('badge-reports');
    const pending = data.tenant?.pendingReviews ?? 0;
    const reports = data.tenant?.openReports ?? 0;
    if (reviewsBadge) {
      reviewsBadge.hidden = pending <= 0;
      reviewsBadge.textContent = pending > 99 ? '99+' : String(pending);
    }
    if (reportsBadge) {
      reportsBadge.hidden = reports <= 0;
      reportsBadge.textContent = reports > 99 ? '99+' : String(reports);
    }
  } catch { /* badge refresh is best-effort */ }
}

export async function reloadSession() {
  try {
    const session = await api.session();
    shell.session = session ?? null;
    if (session?.csrfToken) setCsrfToken(session.csrfToken);
    syncChrome();
    refreshBadges();
    return shell.session;
  } catch (error) {
    shell.session = null;
    syncChrome();
    if (!(error instanceof ApiError)) toast('无法连接管理接口', 'error');
    return null;
  }
}

export function selectApp(appId, { navigateTo = 'current' } = {}) {
  shell.appId = appId || null;
  syncChrome();
  refreshBadges();
  if (navigateTo === 'current') {
    const base = '/' + (currentPath().split('?')[0].split('/').filter(Boolean)[0] ?? 'dashboard');
    if (TENANT_PAGES.has(base) || base === '/dashboard') navigate(base, { replace: true });
    else render();
  } else if (typeof navigateTo === 'string') {
    navigate(navigateTo, { replace: true });
  }
}

setNavigateHook(async ({ handler, params, query, path, title, section }) => {
  const main = document.getElementById('main');
  const basePath = '/' + (path.split('?')[0].split('/').filter(Boolean)[0] ?? '');

  if (basePath === '/') {
    navigate(shell.session ? '/dashboard' : '/login', { replace: true });
    return;
  }

  if (PUBLIC_ONLY.has(basePath)) {
    setMode(false);
    document.title = title ? `${title} · AzureKiln Moderation` : 'AzureKiln Moderation';
    await handler(main, { params, query, ctx: shell.ctx });
    return;
  }

  if (!shell.session) {
    setMode(false);
    navigate(`/login?next=${encodeURIComponent(path)}`, { replace: true });
    return;
  }

  if (SUPER_PAGES.has(basePath) && shell.session.role !== 'super') {
    setMode(true);
    clear(main).append(errorBox('该页面仅限超级管理员访问。'));
    return;
  }

  setMode(true);
  highlightNav(basePath);
  const bcSection = document.getElementById('breadcrumb-section');
  const bcCurrent = document.getElementById('breadcrumb-current');
  if (bcSection) bcSection.textContent = section || '控制台';
  if (bcCurrent) bcCurrent.textContent = title || '控制台';
  document.title = title ? `${title} · AzureKiln Moderation` : 'AzureKiln Moderation';

  if (TENANT_PAGES.has(basePath) && !shell.appId) {
    await reloadSession();
  }
  await handler(main, { params, query, ctx: shell.ctx });
  refreshBadges();
});

export async function boot() {
  applySidebarIcons();
  initTheme();
  initSidebarControls();
  initAccountDropdown();
  setMode(false);

  await reloadSession();
  if (shell.session) await refreshCsrf();

  route('/init', initView, { title: '初始化控制台', section: '初始化', chrome: false });
  route('/login', loginView, { title: '登录', section: '认证', chrome: false });
  route('/password', passwordView, { title: '修改密码', section: '账号安全' });
  for (const [path, handler, title, section] of pages) route(path, handler, { title, section });

  setNotFound(main => {
    clear(main).append(
      el('section', { class: 'card' },
        errorBox('请求的页面不存在'),
        el('div', { class: 'actions' },
          el('a', { class: 'button primary', href: '#/dashboard', text: '返回控制台总览' })
        )
      )
    );
  });

  const logoutBtn = document.getElementById('logout');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      try { await api.logout(); } catch { /* session may already be expired */ }
      shell.session = null;
      shell.appId = null;
      setCurrentApp(null);
      syncChrome();
      navigate('/login', { replace: true });
    });
  }

  const revokeAllBtn = document.getElementById('revoke-all-sessions');
  if (revokeAllBtn) {
    revokeAllBtn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: '登出所有设备',
        message: '将立即注销您在全部浏览器和设备上的登录会话，包括当前页面。',
        confirmText: '确认登出全部',
        danger: true
      });
      if (!ok) return;
      try { await api.revokeAll(); } catch { /* ignore */ }
      shell.session = null;
      shell.appId = null;
      setCurrentApp(null);
      syncChrome();
      toast('已注销全部活动会话', 'ok');
      navigate('/login', { replace: true });
    });
  }

  const selector = document.getElementById('app-select');
  if (selector) {
    selector.addEventListener('change', () => selectApp(selector.value, { navigateTo: 'current' }));
  }

  if (!window.location.hash) {
    navigate(shell.session ? '/dashboard' : '/login', { replace: true });
  }
  start();
}

const appRoot = document.getElementById('app');
if (appRoot) {
  appRoot.dataset.state = 'ready';
  boot().catch(error => {
    const main = document.getElementById('main');
    clear(main).append(errorBox(error instanceof Error ? error.message : '管理后台加载失败'));
  });
}
