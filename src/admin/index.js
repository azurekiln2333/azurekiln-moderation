import { createOriginGuard, isWrite, verifyCsrf } from './csrf.js';
import { initializeAccounts, publicUser } from './accounts.js';
import { initializeSessions } from './sessions.js';
import { initializeLimiter } from './ratelimit.js';
import { resolveGraceMs, resolveStore } from './store.js';
import { initializeSetupCodes } from './setup.js';
import { initializeOidc } from './oidc.js';
import { initializeSettings } from './settings.js';
import { ensureAdminSchema } from './schema.js';
import { ensureSystemApp, recordAdminAudit, SYSTEM_APP_ID } from './audit.js';
import { createTenantRouter } from './tenant.js';

const PORTAL_HOME = '/admin/';
const SAFE_RETURN_HASH = /^\/[A-Za-z0-9/_-]{1,128}$/;

/** Client address used for login throttling and session records. */
function clientIp(req) {
  return req.ip ?? req.socket?.remoteAddress ?? 'unknown';
}

export const SESSION_ROLES = ['super', 'admin', 'viewer'];

/**
 * Admin console backend (contract §5).
 *
 * `initialize(ctx)` builds tables-if-missing, wires the sub-domains into
 * `ctx.admin`, and registers cleanup handlers. `registerRoutes(router, ctx)`
 * mounts every `/admin/api/*` route; the caller mounts the returned router under
 * `/admin/api` behind the JSON body parser.
 */
export function initialize(ctx, options = {}) {
  ensureAdminSchema(ctx);
  ensureSystemApp(ctx);

  const settingsStore = initializeSettings(ctx, options);
  const accounts = initializeAccounts(ctx);
  const sessions = initializeSessions(ctx, {
    getTtlMs: () => settingsStore.get().sessionTtlMs,
    getIdleMs: () => settingsStore.get().sessionIdleMs,
    insecureCookie: options.secureCookies === undefined
      ? (ctx.secureCookies === undefined ? undefined : !ctx.secureCookies)
      : !options.secureCookies
  });
  const limiter = initializeLimiter(ctx, options);
  const store = resolveStore(ctx);
  // Core installs `ctx.appStore` before initializing the console; when it is
  // absent (unit tests, partial checkouts) publish the fallback under the same
  // name so `/v1` authentication and the console agree on one store.
  if (!ctx.appStore) ctx.appStore = store;
  const setupCodes = initializeSetupCodes(ctx);
  const oidc = initializeOidc(ctx, { fetch: options.fetch });
  const sameOrigin = createOriginGuard({
    getPublicOrigin: () => settingsStore.get().publicOrigin
  });

  function keyGraceMs() {
    return settingsStore.get().keyGraceMs;
  }

  /** Public origin used to build the OIDC redirect URI. */
  function callbackUrl(req) {
    const configured = settingsStore.get().publicOrigin;
    if (configured) {
      return `${String(configured).replace(/\/$/, '')}/admin/api/auth/oidc/callback`;
    }
    const host = req.get('host');
    const forwarded = req.get('x-forwarded-proto');
    const proto = forwarded === 'https' || forwarded === 'http' ? forwarded : (req.secure ? 'https' : 'http');
    return `${proto}://${host}/admin/api/auth/oidc/callback`;
  }

  function sessionFrom(req) {
    const row = sessions.resolve(req);
    if (!row) return null;
    const user = accounts.findById(row.admin_id);
    if (!user || user.status !== 'active') return null;
    return {
      sessionId: row.session_id,
      adminId: user.admin_id,
      username: user.username,
      role: user.role,
      displayName: user.display_name,
      email: user.email ?? null,
      csrfToken: row.csrf_token,
      expiresAt: row.expires_at,
      user,
      row
    };
  }

  function requireSession(roles = SESSION_ROLES) {
    return (req, _res, next) => {
      const session = sessionFrom(req);
      if (!session) throw ctx.httpError(401, 'unauthorized', 'Authentication required');
      if (!roles.includes(session.role)) throw ctx.httpError(403, 'forbidden', 'Insufficient role');
      req.adminSession = session;
      next();
    };
  }

  function requireSuper(req, _res, next) {
    requireSession(['super'])(req, _res, next);
  }

  function csrfGuard(req, _res, next) {
    if (!isWrite(req.method)) return next();
    if (!sameOrigin(req)) throw ctx.httpError(403, 'csrf_failed', 'Cross-site request rejected');
    const session = req.adminSession ?? sessionFrom(req);
    if (!session || !verifyCsrf(req, session.row)) {
      throw ctx.httpError(403, 'csrf_failed', 'CSRF token is missing or invalid');
    }
    req.adminSession = session;
    next();
  }

  function assertSameOrigin(req) {
    if (!sameOrigin(req)) throw ctx.httpError(403, 'csrf_failed', 'Cross-site request rejected');
  }

  function recordLogin({ req, session = null, username, ok, adminId = null, method = null }) {
    limiter.record({ username, ip: clientIp(req), success: ok });
    recordAdminAudit(ctx, {
      action: ok ? 'admin.login.success' : 'admin.login.failure',
      actorId: adminId,
      decision: ok ? 'accept' : 'reject',
      data: { username, ip: clientIp(req), method: method ?? (session ? 'session' : 'oidc') }
    });
  }

  ctx.admin = {
    requireSession,
    requireSuper,
    sessionFrom,
    csrfGuard,
    accounts,
    sessions,
    store,
    settings: settingsStore,
    setupCodes,
    oidc,
    limiter,
    assertSameOrigin,
    callbackUrl,
    keyGraceMs,
    recordLogin
  };

  // Sessions, login attempts and OIDC states age out with the shared 365 day cutoff.
  ctx.cleanupHandlers.set('admin_sessions', cutoff => sessions.cleanup(cutoff));
  ctx.cleanupHandlers.set('admin_login_attempts', cutoff => limiter.cleanup(cutoff));
  ctx.cleanupHandlers.set('admin_oidc_states', cutoff => oidc.cleanup(cutoff));

  return ctx.admin;
}

export function isInitialized(ctx) {
  return ctx.db.prepare("SELECT count(*) AS total FROM admin_users WHERE role = 'super' AND status = 'active'")
    .get().total > 0;
}

/** Meta reported by `GET /admin/api/meta`. */
export function meta() {
  return { version: process.env.MODERATION_VERSION ?? '1.0.0' };
}

function safeReturnTo(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!SAFE_RETURN_HASH.test(trimmed)) return null;
  return `${PORTAL_HOME}#${trimmed}`;
}

export function registerRoutes(router, ctx, options = {}) {
  const admin = ctx.admin ?? initialize(ctx, options);
  const { accounts, sessions, store, settings: settingsStore, setupCodes, oidc, limiter, callbackUrl, keyGraceMs } = admin;
  const write = [admin.csrfGuard];

  // Express does not parse cookies without a dependency; the console needs only
  // the single session cookie, so parse it here.
  router.use((req, _res, next) => {
    if (!req.cookies) req.cookies = parseCookieHeader(req.get('cookie'));
    next();
  });

  function sessionPayload(session) {
    return {
      admin: {
        adminId: session.user.admin_id,
        username: session.user.username,
        displayName: session.user.display_name,
        email: session.user.email ?? null,
        role: session.user.role,
        status: session.user.status,
        oidcBound: Boolean(session.user.oidc_issuer && session.user.oidc_sub),
        mustChangePassword: session.user.must_change_password === 1,
        lastLoginAt: session.user.last_login_at
      },
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt
    };
  }

  function startSession(res, { req, adminId }) {
    const issued = sessions.issue({ adminId, ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null });
    sessions.applyCookie(res, issued.token, issued.expiresAt);
    accounts.recordLogin(adminId);
    return issued;
  }

  function setupStatePayload() {
    const required = !isInitialized(ctx);
    return setupCodes.state({ required });
  }

  // ---- 5.1 authentication -------------------------------------------------

  router.get('/setup', (_req, res) => {
    res.json(setupStatePayload());
  });

  router.post('/setup', (req, res) => {
    admin.assertSameOrigin(req);
    if (isInitialized(ctx)) throw ctx.httpError(409, 'already_initialized', 'An administrator already exists');
    const body = ctx.assertObject(req.body);
    const code = body.code;
    if (!setupCodes.consume(code)) {
      throw ctx.httpError(410, 'setup_code_invalid', 'The setup code is invalid, expired or already used');
    }
    const user = accounts.create({
      username: body.username,
      password: body.password,
      displayName: body.displayName ?? null,
      email: body.email ?? null,
      role: 'super',
      createdBy: null
    });
    const issued = startSession(res, { req, adminId: user.admin_id });
    setupCodes.invalidateAll();
    recordAdminAudit(ctx, { action: 'admin.setup', actorId: user.admin_id, targetId: user.admin_id });
    res.status(201).json({
      admin: {
        adminId: user.admin_id,
        username: user.username,
        displayName: user.display_name,
        email: user.email ?? null,
        role: user.role,
        createdAt: user.created_at
      },
      csrfToken: issued.csrfToken,
      expiresAt: issued.expiresAt
    });
  });

  router.get('/auth/config', (_req, res) => {
    const settings = oidc.publicSettings();
    const enabled = oidc.enabled();
    res.json({
      passwordLogin: true,
      oidc: enabled
        ? {
            enabled: true,
            loginUrl: '/admin/api/auth/oidc/start',
            issuer: settings.issuer,
            providerName: settings.providerName
          }
        : {
            enabled: false,
            loginUrl: null,
            issuer: null
          }
    });
  });

  router.post('/session', (req, res) => {
    admin.assertSameOrigin(req);
    const body = ctx.assertObject(req.body);
    const username = ctx.stringField(body.username, 'username', { max: 64 });
    const password = ctx.stringField(body.password, 'password', { max: 200 });
    const blocked = limiter.check({ username, ip: clientIp(req) });
    if (blocked) {
      res.set('Retry-After', String(Math.ceil(blocked.retryAfterMs / 1000)));
      throw ctx.httpError(429, 'rate_limited', 'Too many failed login attempts');
    }
    const result = accounts.verify(username, password);
    if (!result || !result.matched) {
      if (result?.row) accounts.recordFailure(result.row.admin_id);
      admin.recordLogin({ req, username, ok: false, adminId: result?.row?.admin_id ?? null, method: 'password' });
      if (result?.disabled) throw ctx.httpError(401, 'account_disabled', 'This account is disabled');
      throw ctx.httpError(401, 'invalid_credentials', 'Invalid username or password');
    }
    limiter.clearUser({ username, ip: clientIp(req) });
    const user = result.row;
    const issued = startSession(res, { req, adminId: user.admin_id });
    admin.recordLogin({ req, session: issued, username: user.username, ok: true, adminId: user.admin_id, method: 'password' });
    const session = admin.sessionFrom(req) ?? {
      user, csrfToken: issued.csrfToken, expiresAt: issued.expiresAt
    };
    res.json({
      admin: sessionPayload({ ...session, user }).admin,
      csrfToken: issued.csrfToken,
      expiresAt: issued.expiresAt
    });
  });

  router.get('/session', admin.requireSession(), (req, res) => {
    res.json(sessionPayload(req.adminSession));
  });

  router.delete('/session', admin.requireSession(), ...write, (req, res) => {
    sessions.revoke(req.adminSession.sessionId);
    sessions.clearCookie(res);
    recordAdminAudit(ctx, { action: 'admin.logout', actorId: req.adminSession.adminId });
    res.json({ ok: true });
  });

  router.post('/session/password', admin.requireSession(), ...write, (req, res) => {
    const body = ctx.assertObject(req.body);
    const currentPassword = ctx.stringField(body.currentPassword, 'currentPassword', { max: 200 });
    const newPassword = ctx.stringField(body.newPassword, 'newPassword', { max: 200 });
    const result = accounts.verify(req.adminSession.username, currentPassword);
    if (!result?.matched) {
      admin.recordLogin({ req, username: req.adminSession.username, ok: false, adminId: req.adminSession.adminId, method: 'password' });
      throw ctx.httpError(401, 'invalid_credentials', 'Current password is incorrect');
    }
    accounts.setPassword(req.adminSession.adminId, newPassword);
    sessions.revokeOthers(req.adminSession.adminId, req.adminSession.sessionId);
    recordAdminAudit(ctx, { action: 'admin.password.change', actorId: req.adminSession.adminId });
    res.json({ ok: true });
  });

  router.post('/session/revoke-all', admin.requireSession(), ...write, (req, res) => {
    sessions.revokeAdmin(req.adminSession.adminId);
    sessions.clearCookie(res);
    recordAdminAudit(ctx, { action: 'admin.session.revoke_all', actorId: req.adminSession.adminId });
    res.json({ ok: true });
  });

  // ---- OIDC / AzureKiln SSO ----------------------------------------------

  router.get('/auth/oidc/start', async (req, res) => {
    if (!oidc.enabled()) throw ctx.httpError(404, 'not_configured', 'not_configured');
    const returnTo = safeReturnTo(typeof req.query.next === 'string' ? req.query.next : null);
    const { authorizationUrl } = await oidc.beginAuthorization({
      redirectUri: callbackUrl(req),
      returnTo
    });
    res.redirect(302, authorizationUrl);
  });

  router.get('/auth/oidc/callback', async (req, res) => {
    const encoded = req.query.state;
    const state = typeof encoded === 'string' ? encoded : '';
    const stored = oidc.consumeState(state);
    const redirect = suffix => res.redirect(302, `${PORTAL_HOME}#/login?error=${encodeURIComponent(suffix)}`);
    if (!stored) return redirect('oidc_state');
    if (typeof req.query.error === 'string') return redirect('oidc_denied');
    const code = req.query.code;
    if (typeof code !== 'string' || code.length === 0) return redirect('oidc');

    let identity;
    try {
      identity = await oidc.completeLogin({
        code,
        codeVerifier: stored.codeVerifier,
        nonce: stored.nonce,
        redirectUri: callbackUrl(req)
      });
    } catch (error) {
      const reason = error?.status === 403 ? 'oidc_forbidden'
        : error?.status === 502 ? 'oidc_upstream' : 'oidc';
      recordAdminAudit(ctx, {
        action: 'admin.login.oidc_failed', decision: 'reject',
        data: { error: error?.error ?? 'oidc_failure', reason }
      });
      return redirect(reason);
    }

    // Account resolution:
    //   1. Exact `(oidc_issuer, oidc_sub)` match (immutable subject binding);
    //   2. Verified email matched against `admin_users.email` or `username`;
    //   3. Optional JIT provisioning when enabled in SSO settings.
    let user = accounts.findByOidcSubject(identity.issuer, identity.sub);
    if (!user && identity.email) {
      const matched = accounts.findByEmail(identity.email) ?? accounts.findByUsername(identity.email);
      if (matched) {
        try {
          user = accounts.bindOidc(matched.admin_id, {
            issuer: identity.issuer,
            sub: identity.sub,
            email: identity.email,
            displayName: identity.displayName
          });
        } catch {
          recordAdminAudit(ctx, {
            action: 'admin.login.oidc_failed', decision: 'reject',
            data: { reason: 'subject_conflict', sub: identity.sub }
          });
          return redirect('oidc_conflict');
        }
      }
    }
    if (!user && identity.settings.autoProvision) {
      try {
        user = accounts.provisionFromOidc({
          issuer: identity.issuer,
          sub: identity.sub,
          email: identity.email || null,
          preferredUsername: identity.preferredUsername,
          displayName: identity.displayName,
          role: identity.settings.defaultRole
        });
        recordAdminAudit(ctx, {
          action: 'admin.user.oidc_provision', actorId: user.admin_id, targetId: user.admin_id,
          data: { username: user.username, role: user.role, issuer: identity.issuer, sub: identity.sub }
        });
      } catch {
        recordAdminAudit(ctx, {
          action: 'admin.login.oidc_failed', decision: 'reject',
          data: { reason: 'provision_failed', sub: identity.sub }
        });
        return redirect('oidc');
      }
    }
    if (!user) {
      recordAdminAudit(ctx, {
        action: 'admin.login.oidc_failed', decision: 'reject',
        data: { reason: 'unlinked', email: identity.email || null, sub: identity.sub }
      });
      return redirect('oidc_unlinked');
    }
    if (user.status !== 'active') {
      recordAdminAudit(ctx, {
        action: 'admin.login.oidc_failed', actorId: user.admin_id, decision: 'reject',
        data: { reason: 'account_disabled', username: user.username }
      });
      return redirect('oidc_disabled');
    }
    const issued = startSession(res, { req, adminId: user.admin_id });
    admin.recordLogin({ req, session: issued, username: user.username, ok: true, adminId: user.admin_id, method: 'oidc' });
    res.redirect(302, stored.returnTo ?? `${PORTAL_HOME}#/dashboard`);
  });

  // ---- 5.2 applications and keys -----------------------------------------

  router.get('/apps', admin.requireSession(), (req, res) => {
    const { limit, offset } = ctx.pagination(req.query);
    const status = ctx.stringField(req.query.status, 'status', { required: false, values: ['active', 'disabled'] });
    const q = ctx.stringField(req.query.q, 'q', { required: false, max: 128 });
    const needle = q ? q.toLowerCase() : null;
    const rows = store.listApps({ status: status ?? undefined }).filter(app => {
      if (!needle) return true;
      return app.appId.toLowerCase().includes(needle) || (app.name && app.name.toLowerCase().includes(needle));
    });
    const items = rows.slice(offset, offset + limit).map(app => ({
      ...app,
      keySummary: store.keySummary(app.appId)
    }));
    res.json({ items, total: rows.length, limit, offset });
  });

  router.post('/apps', admin.requireSession(['super', 'admin']), ...write, (req, res) => {
    const body = ctx.assertObject(req.body);
    const app = store.createApp({ appId: body.appId, name: body.name });
    // The plaintext pair is returned exactly once, here.
    const keys = store.issueKeys(app.appId, { graceMs: resolveGraceMs(body.graceMs, keyGraceMs()) });
    recordAdminAudit(ctx, { action: 'admin.app.create', actorId: req.adminSession.adminId,
      targetId: app.appId, data: { name: app.name } });
    store.invalidateAudienceCache(app.appId);
    res.status(201).json({ app, keys: { apiKey: keys.apiKey, adminKey: keys.adminKey } });
  });

  function requireApp(appId) {
    const app = store.getApp(appId);
    if (!app) throw ctx.httpError(404, 'not_found', 'App not found');
    return app;
  }

  router.get('/apps/:appId', admin.requireSession(), (req, res) => {
    res.json(requireApp(req.params.appId));
  });

  router.patch('/apps/:appId', admin.requireSession(['super', 'admin']), ...write, (req, res) => {
    const body = ctx.assertObject(req.body);
    const patch = {};
    if (Object.hasOwn(body, 'name')) patch.name = body.name;
    if (Object.hasOwn(body, 'status')) patch.status = body.status;
    const app = store.updateApp(req.params.appId, patch);
    if (!app) throw ctx.httpError(404, 'not_found', 'App not found');
    recordAdminAudit(ctx, { action: 'admin.app.update', actorId: req.adminSession.adminId,
      targetId: app.appId, data: { name: app.name, status: app.status } });
    store.invalidateAudienceCache(app.appId);
    res.json(app);
  });

  router.delete('/apps/:appId', admin.requireSuper, ...write, (req, res) => {
    if (!store.getApp(req.params.appId)) throw ctx.httpError(404, 'not_found', 'App not found');
    const result = store.deleteApp(req.params.appId);
    if (!result) throw ctx.httpError(404, 'not_found', 'App not found');
    recordAdminAudit(ctx, { action: 'admin.app.delete', actorId: req.adminSession.adminId, targetId: req.params.appId });
    store.invalidateAudienceCache(req.params.appId);
    res.json(result);
  });

  router.get('/apps/:appId/keys', admin.requireSession(), (req, res) => {
    requireApp(req.params.appId);
    res.json({ items: store.listKeys(req.params.appId) ?? [] });
  });

  function graceFrom(body) {
    const fallback = keyGraceMs();
    if (!body || body.graceMs === undefined) return fallback;
    return resolveGraceMs(body.graceMs, fallback);
  }

  function mintInto(req, res, storeMethod, action) {
    const body = req.body === undefined || req.body === null ? {} : ctx.assertObject(req.body);
    const issued = store[storeMethod](req.params.appId, { graceMs: graceFrom(body) });
    if (!issued) throw ctx.httpError(404, 'not_found', 'App not found');
    recordAdminAudit(ctx, { action, actorId: req.adminSession.adminId,
      targetId: req.params.appId, data: { graceUntil: issued.graceUntil } });
    store.invalidateAudienceCache(req.params.appId);
    return issued;
  }

  router.post('/apps/:appId/keys', admin.requireSession(['super', 'admin']), ...write, (req, res) => {
    res.status(201).json(mintInto(req, res, 'issueKeys', 'admin.key.issue'));
  });

  router.post('/apps/:appId/keys/rotate', admin.requireSession(['super', 'admin']), ...write, (req, res) => {
    res.json(mintInto(req, res, 'rotateKeys', 'admin.key.rotate'));
  });

  router.post('/apps/:appId/keys/revoke', admin.requireSession(['super', 'admin']), ...write, (req, res) => {
    const body = req.body === undefined || req.body === null ? {} : ctx.assertObject(req.body);
    const reason = ctx.stringField(body.reason, 'reason', { required: false, max: 128 });
    const result = store.revokeKeys(req.params.appId, { reason });
    if (!result) throw ctx.httpError(404, 'not_found', 'App not found');
    recordAdminAudit(ctx, { action: 'admin.key.revoke', actorId: req.adminSession.adminId,
      targetId: req.params.appId, data: { reason } });
    store.invalidateAudienceCache(req.params.appId);
    res.json(result);
  });

  // ---- 5.3 tenant resources ----------------------------------------------

  const tenant = createTenantRouter(ctx, options.modules ?? []);
  // Reject unknown or reserved tenants before the shared handlers run, so every
  // per-application route reports 404 instead of an empty collection.
  function requireKnownApp(req, _res, next) {
    const appId = req.params.appId;
    if (typeof appId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(appId) || appId === SYSTEM_APP_ID ||
        !ctx.appStore.getApp(appId)) {
      throw ctx.httpError(404, 'not_found', 'App not found');
    }
    next();
  }
  router.use('/apps/:appId', admin.requireSession(), admin.csrfGuard, requireKnownApp, tenant);

  // ---- 5.4 admins (super only) -------------------------------------------

  router.get('/admins', admin.requireSuper, (req, res) => {
    const { limit, offset } = ctx.pagination(req.query);
    const status = ctx.stringField(req.query.status, 'status', { required: false, values: ['active', 'disabled'] });
    const role = ctx.stringField(req.query.role, 'role', { required: false, values: ['super', 'admin', 'viewer'] });
    res.json(accounts.list({ status, role, limit, offset }));
  });

  router.post('/admins', admin.requireSuper, ...write, (req, res) => {
    const body = ctx.assertObject(req.body);
    const user = accounts.create({
      username: body.username,
      password: body.password,
      displayName: body.displayName ?? null,
      email: body.email ?? null,
      role: body.role ?? 'admin',
      createdBy: req.adminSession.adminId
    });
    recordAdminAudit(ctx, { action: 'admin.user.create', actorId: req.adminSession.adminId,
      targetId: user.admin_id, data: { username: user.username, role: user.role } });
    res.status(201).json(publicUser(user));
  });

  router.patch('/admins/:adminId', admin.requireSuper, ...write, (req, res) => {
    const body = ctx.assertObject(req.body);
    const user = accounts.updateProfile(req.params.adminId, {
      displayName: body.displayName,
      email: body.email,
      role: body.role,
      status: body.status,
      unbindOidc: body.unbindOidc
    });
    if (body.status === 'disabled' || body.role !== undefined) {
      // A role or status change must not leave a stale session with old rights.
      sessions.revokeAdmin(user.admin_id);
    }
    recordAdminAudit(ctx, { action: 'admin.user.update', actorId: req.adminSession.adminId,
      targetId: user.admin_id, data: { role: user.role, status: user.status, unbindOidc: Boolean(body.unbindOidc) } });
    res.json(publicUser(user));
  });

  router.post('/admins/:adminId/password', admin.requireSuper, ...write, (req, res) => {
    const body = ctx.assertObject(req.body);
    const mustChange = body.mustChangePassword ?? false;
    if (typeof mustChange !== 'boolean') throw ctx.httpError(400, 'invalid_request', 'mustChangePassword must be a boolean');
    accounts.setPassword(req.params.adminId, body.newPassword, { mustChangePassword: mustChange });
    sessions.revokeAdmin(req.params.adminId);
    recordAdminAudit(ctx, { action: 'admin.user.password', actorId: req.adminSession.adminId,
      targetId: req.params.adminId });
    res.json({ ok: true });
  });

  router.delete('/admins/:adminId', admin.requireSuper, ...write, (req, res) => {
    const target = accounts.findById(req.params.adminId);
    if (!target) throw ctx.httpError(404, 'not_found', 'Admin not found');
    if (target.admin_id === req.adminSession.adminId) {
      throw ctx.httpError(409, 'conflict', 'You cannot delete your own account');
    }
    if (target.role === 'super' && target.status === 'active' && accounts.countActiveSupers() <= 1) {
      throw ctx.httpError(409, 'last_super_admin', 'At least one active super administrator is required');
    }
    sessions.revokeAdmin(target.admin_id);
    accounts.remove(target.admin_id);
    recordAdminAudit(ctx, { action: 'admin.user.delete', actorId: req.adminSession.adminId, targetId: target.admin_id });
    res.json({ deleted: true });
  });

  // ---- 5.5 System & OIDC settings (super only) ---------------------------

  router.get('/settings/system', admin.requireSuper, (req, res) => {
    res.json({
      ...settingsStore.publicView(),
      effectiveCallbackUrl: callbackUrl(req)
    });
  });

  router.put('/settings/system', admin.requireSuper, ...write, (req, res) => {
    const body = ctx.assertObject(req.body);
    const saved = settingsStore.save(body);
    recordAdminAudit(ctx, {
      action: 'admin.settings.update',
      actorId: req.adminSession.adminId,
      data: {
        publicOrigin: saved.publicOrigin,
        keyGraceMs: saved.keyGraceMs,
        sessionTtlMs: saved.sessionTtlMs,
        sessionIdleMs: saved.sessionIdleMs
      }
    });
    res.json({
      ...saved,
      effectiveCallbackUrl: callbackUrl(req)
    });
  });

  router.get('/settings/oidc', admin.requireSuper, (req, res) => {
    res.json({
      ...oidc.publicSettings(),
      callbackUrl: callbackUrl(req)
    });
  });

  router.put('/settings/oidc', admin.requireSuper, ...write, async (req, res) => {
    const body = ctx.assertObject(req.body);
    const saved = await oidc.save({
      enabled: body.enabled,
      providerName: body.providerName,
      issuer: body.issuer,
      clientId: body.clientId,
      clientSecret: body.clientSecret,
      tokenAuthMethod: body.tokenAuthMethod,
      allowedEmails: body.allowedEmails,
      scopes: body.scopes,
      requireAdminRole: body.requireAdminRole,
      autoProvision: body.autoProvision,
      defaultRole: body.defaultRole,
      redirectUri: callbackUrl(req)
    });
    recordAdminAudit(ctx, {
      action: 'admin.oidc.update',
      actorId: req.adminSession.adminId,
      data: {
        enabled: saved.enabled,
        issuer: saved.issuer ?? null,
        requireAdminRole: saved.requireAdminRole,
        autoProvision: saved.autoProvision
      }
    });
    res.json({
      ...saved,
      callbackUrl: callbackUrl(req)
    });
  });

  router.post('/settings/oidc/test', admin.requireSuper, ...write, async (req, res) => {
    const body = ctx.assertObject(req.body);
    const issuer = ctx.stringField(body.issuer, 'issuer', { max: 512 });
    const result = await oidc.testConnection({ issuer });
    res.json({ ...result, callbackUrl: callbackUrl(req) });
  });

  router.delete('/settings/oidc', admin.requireSuper, ...write, (req, res) => {
    oidc.clear();
    recordAdminAudit(ctx, { action: 'admin.oidc.delete', actorId: req.adminSession.adminId });
    res.json({ deleted: true });
  });

  // ---- 5.6 System audit, dashboard overview, and meta --------------------

  router.get('/audit', admin.requireSuper, (req, res) => {
    const { limit, offset } = ctx.pagination(req.query);
    const action = ctx.stringField(req.query.action, 'action', { required: false, max: 64 });
    const params = [SYSTEM_APP_ID];
    const where = action ? 'app_id = ? AND action = ?' : 'app_id = ?';
    if (action) params.push(action);
    const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE ${where}`).get(...params).n;
    const items = ctx.db.prepare(`SELECT * FROM audit_events WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset).map(row => ({
        id: row.id,
        appId: row.app_id,
        action: row.action,
        actorId: row.actor_id,
        targetId: row.target_id,
        decision: row.decision,
        data: JSON.parse(row.data),
        createdAt: row.created_at
      }));
    res.json({ items, total, limit, offset });
  });

  router.get('/dashboard', admin.requireSession(), (req, res) => {
    const apps = store.listApps({});
    const activeApps = apps.filter(app => app.status === 'active').length;
    const requestedAppId = ctx.stringField(req.query.appId, 'appId', { required: false, max: 64 });
    const selectedApp = requestedAppId
      ? apps.find(app => app.appId === requestedAppId) ?? null
      : (apps[0] ?? null);

    let tenantStats = null;
    if (selectedApp) {
      const id = selectedApp.appId;
      const keywordsTotal = ctx.db.prepare('SELECT COUNT(*) AS n FROM keywords WHERE app_id = ?').get(id).n;
      const keywordsEnabled = ctx.db.prepare('SELECT COUNT(*) AS n FROM keywords WHERE app_id = ? AND enabled = 1').get(id).n;
      const ipRulesEnabled = ctx.db.prepare('SELECT COUNT(*) AS n FROM ip_rules WHERE app_id = ? AND enabled = 1').get(id).n;
      const scenesEnabled = safeCount(ctx.db, 'SELECT COUNT(*) AS n FROM review_policies WHERE app_id = ? AND pre_review = 1', id);
      const pendingReviews = safeCount(ctx.db, "SELECT COUNT(*) AS n FROM review_items WHERE app_id = ? AND status = 'pending'", id);
      const openReports = safeCount(ctx.db, "SELECT COUNT(*) AS n FROM reports WHERE app_id = ? AND status IN ('open', 'accepted')", id);
      const recentAudit = ctx.db.prepare(`SELECT id, action, actor_id, target_id, decision, created_at
        FROM audit_events WHERE app_id = ? ORDER BY created_at DESC, id DESC LIMIT 8`).all(id).map(row => ({
        id: row.id, action: row.action, actorId: row.actor_id, targetId: row.target_id,
        decision: row.decision, createdAt: row.created_at
      }));
      tenantStats = {
        appId: id,
        name: selectedApp.name,
        status: selectedApp.status,
        keywordsTotal,
        keywordsEnabled,
        ipRulesEnabled,
        scenesEnabled,
        pendingReviews,
        openReports,
        recentAudit
      };
    }

    res.json({
      ...meta(),
      appsTotal: apps.length,
      appsActive: activeApps,
      oidcEnabled: oidc.enabled(),
      oidcProviderName: oidc.enabled() ? oidc.publicSettings().providerName : null,
      adminsTotal: req.adminSession.role === 'super' ? accounts.count() : null,
      publicOrigin: settingsStore.get().publicOrigin,
      tenant: tenantStats
    });
  });

  router.get('/meta', admin.requireSession(), (req, res) => {
    res.json({
      ...meta(),
      setupRequired: !isInitialized(ctx),
      oidcEnabled: oidc.enabled(),
      apps: store.listApps({}).length,
      admin: {
        adminId: req.adminSession.adminId,
        username: req.adminSession.username,
        displayName: req.adminSession.displayName,
        role: req.adminSession.role
      }
    });
  });

  return router;
}

function safeCount(db, sql, ...args) {
  try {
    return db.prepare(sql).get(...args)?.n ?? 0;
  } catch (error) {
    if (/no such table/.test(error.message)) return 0;
    throw error;
  }
}

export function parseCookieHeader(header) {
  const jar = Object.create(null);
  if (typeof header !== 'string' || header.length === 0) return jar;
  for (const pair of header.split(';')) {
    const index = pair.indexOf('=');
    if (index < 1) continue;
    const name = pair.slice(0, index).trim();
    if (!/^[\w.-]+$/.test(name) || name in jar) continue;
    const value = pair.slice(index + 1).trim();
    try {
      jar[name] = decodeURIComponent(value);
    } catch {
      jar[name] = value;
    }
  }
  return jar;
}
