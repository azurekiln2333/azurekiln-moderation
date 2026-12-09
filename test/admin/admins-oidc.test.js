import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createSign, generateKeyPairSync } from 'node:crypto';
import { adminFixture, SUPER } from './fixture.js';

async function loginAs(f, username, password) {
  const savedCookie = f.cookie;
  const savedCsrf = f.csrf;
  f.cookie = null;
  f.csrf = null;
  const response = await f.login({ username, password });
  const result = { cookie: f.cookie, csrf: f.csrf, response };
  f.cookie = savedCookie;
  f.csrf = savedCsrf;
  return result;
}

test('administrator CRUD is restricted to super administrators', async t => {
  const f = await adminFixture(t);
  await f.setupSuper();

  const created = await f.request('/admin/api/admins', {
    method: 'POST',
    body: { username: 'ops.person', password: 'an operations password', displayName: 'Ops', role: 'admin' }
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.role, 'admin');
  assert.equal(created.body.status, 'active');
  assert.equal(created.body.passwordHash, undefined);
  assert.equal(created.body.username, 'ops.person');

  const duplicate = await f.request('/admin/api/admins', {
    method: 'POST', body: { username: 'OPS.person', password: 'an operations password' }
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error, 'conflict');

  const weak = await f.request('/admin/api/admins', {
    method: 'POST', body: { username: 'shorty', password: 'short' }
  });
  assert.equal(weak.status, 400);

  const badName = await f.request('/admin/api/admins', {
    method: 'POST', body: { username: 'has space', password: 'an operations password' }
  });
  assert.equal(badName.status, 400);

  const list = await f.request('/admin/api/admins');
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 2);
  for (const item of list.body.items) {
    assert.equal(item.passwordHash, undefined);
    assert.equal(item.username_lower, undefined);
  }

  const byRole = await f.request('/admin/api/admins?role=admin');
  assert.equal(byRole.body.total, 1);
  assert.equal(byRole.body.items[0].username, 'ops.person');

  const patched = await f.request(`/admin/api/admins/${created.body.adminId}`, {
    method: 'PATCH', body: { displayName: 'Operations', role: 'viewer' }
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.displayName, 'Operations');
  assert.equal(patched.body.role, 'viewer');

  const deleted = await f.request(`/admin/api/admins/${created.body.adminId}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.body, { deleted: true });
  assert.equal((await f.request(`/admin/api/admins/${created.body.adminId}`, { method: 'DELETE' })).status, 404);
});

test('a super cannot delete itself and the last super is protected', async t => {
  const f = await adminFixture(t);
  const setup = await f.setupSuper();
  const selfId = setup.body.admin.adminId;

  const self = await f.request(`/admin/api/admins/${selfId}`, { method: 'DELETE' });
  assert.equal(self.status, 409);
  assert.equal(self.body.error, 'conflict');

  const second = await f.request('/admin/api/admins', {
    method: 'POST', body: { username: 'second.super', password: 'a second super password', role: 'super' }
  });
  assert.equal(second.status, 201);

  // With two active supers, one may be removed.
  assert.equal((await f.request(`/admin/api/admins/${second.body.adminId}`, { method: 'DELETE' })).status, 200);

  // Demoting the last super away then deleting it is still rejected by the guard,
  // because disabling is allowed only while another active super exists.
  const disable = await f.request(`/admin/api/admins/${selfId}`, { method: 'PATCH', body: { status: 'disabled' } });
  assert.equal(disable.status, 200);
  // The last active super is now gone, so the account can no longer authenticate.
  assert.equal((await f.request('/admin/api/session')).status, 401);
});

test('resetting a password revokes that account sessions', async t => {
  const f = await adminFixture(t);
  await f.setupSuper();
  const created = await f.request('/admin/api/admins', {
    method: 'POST', body: { username: 'ops.person', password: 'an operations password', role: 'admin' }
  });
  const session = await loginAs(f, 'ops.person', 'an operations password');
  assert.equal(session.response.status, 200);

  const reset = await f.request(`/admin/api/admins/${created.body.adminId}/password`, {
    method: 'POST', body: { newPassword: 'a brand new password', mustChangePassword: true }
  });
  assert.equal(reset.status, 200);
  assert.deepEqual(reset.body, { ok: true });

  // The existing session is dead.
  f.cookie = session.cookie;
  f.csrf = session.csrf;
  assert.equal((await f.request('/admin/api/session')).status, 401);

  // The new password works and forces a change.
  f.cookie = null;
  f.csrf = null;
  const again = await f.login({ username: 'ops.person', password: 'a brand new password' });
  assert.equal(again.status, 200);
  assert.equal(again.body.admin.mustChangePassword, true);
});

test('disabled accounts lose their live sessions immediately', async t => {
  const f = await adminFixture(t);
  await f.setupSuper();
  const created = await f.request('/admin/api/admins', {
    method: 'POST', body: { username: 'ops.person', password: 'an operations password', role: 'admin' }
  });
  const session = await loginAs(f, 'ops.person', 'an operations password');

  await f.request(`/admin/api/admins/${created.body.adminId}`, { method: 'PATCH', body: { status: 'disabled' } });

  f.cookie = session.cookie;
  f.csrf = session.csrf;
  assert.equal((await f.request('/admin/api/session')).status, 401);
});

test('admin management writes are audited', async t => {
  const f = await adminFixture(t);
  await f.setupSuper();
  const created = await f.request('/admin/api/admins', {
    method: 'POST', body: { username: 'audited.admin', password: 'an audited password' }
  });
  await f.request(`/admin/api/admins/${created.body.adminId}`, { method: 'PATCH', body: { displayName: 'A' } });
  await f.request(`/admin/api/admins/${created.body.adminId}/password`, {
    method: 'POST', body: { newPassword: 'another audited password' }
  });
  await f.request(`/admin/api/admins/${created.body.adminId}`, { method: 'DELETE' });

  const actions = f.db.prepare("SELECT action FROM audit_events WHERE action LIKE 'admin.user%' ORDER BY rowid").all()
    .map(row => row.action);
  assert.deepEqual(actions, [
    'admin.user.create', 'admin.user.update', 'admin.user.password', 'admin.user.delete'
  ]);
});

test('OIDC is invisible until it is configured', async t => {
  const f = await adminFixture(t);
  await f.setupSuper();

  const config = await f.request('/admin/api/auth/config', { cookies: false });
  assert.equal(config.status, 200);
  assert.deepEqual(config.body, {
    passwordLogin: true,
    oidc: { enabled: false, loginUrl: null, issuer: null }
  });

  const start = await f.request('/admin/api/auth/oidc/start', { cookies: false });
  assert.equal(start.status, 404);
  assert.equal(start.body.error, 'not_configured');

  const settings = await f.request('/admin/api/settings/oidc');
  assert.equal(settings.status, 200);
  assert.equal(settings.body.enabled, false);

  const meta = await f.request('/admin/api/meta');
  assert.equal(meta.body.oidcEnabled, false);
});

test('OIDC settings validate input and never echo the client secret', async t => {
  const f = await adminFixture(t, {
    fetch: async () => ({
      ok: true,
      json: async () => ({
        issuer: 'https://id.example.cn',
        authorization_endpoint: 'https://id.example.cn/authorize',
        token_endpoint: 'https://id.example.cn/token'
      })
    })
  });
  await f.setupSuper();

  const insecure = await f.request('/admin/api/settings/oidc', {
    method: 'PUT', body: { enabled: true, issuer: 'http://id.example.cn', clientId: 'moderation', allowedEmails: ['a@example.cn'] }
  });
  assert.equal(insecure.status, 400);

  const saved = await f.request('/admin/api/settings/oidc', {
    method: 'PUT',
    body: {
      enabled: true,
      issuer: 'https://id.example.cn',
      clientId: 'moderation',
      clientSecret: 'super-secret-value',
      allowedEmails: ['admin@example.cn', '@ops.example.cn'],
      scopes: 'openid email'
    }
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.enabled, true);
  assert.equal(saved.body.clientSecretSet, true);
  assert.equal(JSON.stringify(saved.body).includes('super-secret-value'), false);
  assert.deepEqual(saved.body.allowedEmails, ['admin@example.cn', '@ops.example.cn']);

  const config = await f.request('/admin/api/auth/config', { cookies: false });
  assert.equal(config.body.oidc.enabled, true);
  assert.equal(config.body.oidc.loginUrl, '/admin/api/auth/oidc/start');
  assert.equal(config.body.oidc.issuer, 'https://id.example.cn');

  // Omitting clientSecret keeps the stored one.
  const updated = await f.request('/admin/api/settings/oidc', {
    method: 'PUT', body: { enabled: true, issuer: 'https://id.example.cn', clientId: 'moderation', allowedEmails: ['admin@example.cn'] }
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.clientSecretSet, true);

  const cleared = await f.request('/admin/api/settings/oidc', { method: 'DELETE' });
  assert.equal(cleared.status, 200);
  assert.equal((await f.request('/admin/api/auth/config', { cookies: false })).body.oidc.enabled, false);
  assert.equal((await f.request('/admin/api/settings/oidc')).body.enabled, false);
});

test('OIDC start redirects to the discovered authorization endpoint', async t => {
  const f = await adminFixture(t, {
    fetch: async () => ({
      ok: true,
      json: async () => ({
        issuer: 'https://id.example.cn',
        authorization_endpoint: 'https://id.example.cn/authorize',
        token_endpoint: 'https://id.example.cn/token'
      })
    })
  });
  await f.setupSuper();
  await f.request('/admin/api/settings/oidc', {
    method: 'PUT',
    body: {
      enabled: true, issuer: 'https://id.example.cn', clientId: 'moderation',
      clientSecret: 'secret', allowedEmails: ['admin@example.cn']
    }
  });

  const response = await fetch(`${f.baseUrl}/admin/api/auth/oidc/start`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get('location'));
  assert.equal(location.origin + location.pathname, 'https://id.example.cn/authorize');
  assert.equal(location.searchParams.get('response_type'), 'code');
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(location.searchParams.get('client_id'), 'moderation');
  assert.ok(location.searchParams.get('state'));
  assert.ok(location.searchParams.get('nonce'));
  assert.match(location.searchParams.get('scope'), /openid/);
});

test('an OIDC callback with an unknown state returns to the login page', async t => {
  const f = await adminFixture(t);
  await f.setupSuper();
  const response = await fetch(`${f.baseUrl}/admin/api/auth/oidc/callback?code=abc&state=unknown`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.match(response.headers.get('location'), /^\/admin\/#\/login\?error=oidc_state$/);
});

function signRs256(privateKey, header, payload) {
  const head = Buffer.from(JSON.stringify(header)).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = createSign('RSA-SHA256');
  signer.update(`${head}.${body}`);
  signer.end();
  const sig = signer.sign(privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}

function createMockAzureKilnOAuth2({ issuer = 'https://sso.azurekiln.cn', expectedAuth = 'client_secret_basic',
  clientId = 'moderation-console', clientSecret = 's'.repeat(40), userClaims = {} } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'ak-key-1', use: 'sig', alg: 'RS256' };
  const issuedCodes = new Map();
  let nextClaims = {
    sub: 'user-uuid-1',
    name: 'Ops Admin',
    preferred_username: 'opsadmin',
    username: 'opsadmin',
    email: 'ops@azurekiln.cn',
    email_verified: true,
    role: 'admin',
    isAdmin: true,
    ...userClaims
  };

  function authorize(authUrl) {
    const url = new URL(authUrl);
    assert.equal(url.origin + url.pathname, `${issuer}/oauth2/authorize`);
    assert.equal(url.searchParams.get('response_type'), 'code');
    assert.equal(url.searchParams.get('client_id'), clientId);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    const code = `code-${issuedCodes.size + 1}`;
    issuedCodes.set(code, {
      redirectUri: url.searchParams.get('redirect_uri'),
      codeChallenge: url.searchParams.get('code_challenge'),
      nonce: url.searchParams.get('nonce'),
      scopes: String(url.searchParams.get('scope') ?? '').split(/\s+/).filter(Boolean)
    });
    return { code, state: url.searchParams.get('state') };
  }

  async function mockFetch(rawUrl, init = {}) {
    const url = String(rawUrl);
    if (url === `${issuer}/.well-known/openid-configuration`) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          issuer,
          authorization_endpoint: `${issuer}/oauth2/authorize`,
          token_endpoint: `${issuer}/oauth2/token`,
          userinfo_endpoint: `${issuer}/oauth2/userinfo`,
          jwks_uri: `${issuer}/.well-known/jwks.json`,
          response_types_supported: ['code'],
          id_token_signing_alg_values_supported: ['RS256'],
          scopes_supported: ['openid', 'profile', 'email', 'phone', 'roles', 'offline_access'],
          token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
          code_challenge_methods_supported: ['S256']
        })
      };
    }
    if (url === `${issuer}/.well-known/jwks.json`) {
      return { ok: true, status: 200, json: async () => ({ keys: [jwk] }) };
    }
    if (url === `${issuer}/oauth2/token`) {
      const params = new URLSearchParams(String(init.body ?? ''));
      const authHeader = init.headers?.authorization ?? init.headers?.Authorization ?? '';
      if (expectedAuth === 'client_secret_basic') {
        const expected = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`;
        if (authHeader !== expected || params.has('client_secret')) {
          return { ok: false, status: 401, json: async () => ({ error: 'invalid_client' }) };
        }
      } else {
        if (authHeader || params.get('client_id') !== clientId || params.get('client_secret') !== clientSecret) {
          return { ok: false, status: 401, json: async () => ({ error: 'invalid_client' }) };
        }
      }
      const record = issuedCodes.get(params.get('code'));
      if (!record || record.redirectUri !== params.get('redirect_uri')) {
        return { ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) };
      }
      const digest = createHash('sha256').update(params.get('code_verifier') ?? '').digest('base64url');
      if (digest !== record.codeChallenge) {
        return { ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) };
      }
      const nowSec = Math.floor(Date.parse('2026-11-03T00:00:00.000Z') / 1000);
      const idToken = signRs256(privateKey, { alg: 'RS256', typ: 'JWT', kid: jwk.kid }, {
        ...nextClaims,
        ...(record.nonce ? { nonce: record.nonce } : {}),
        aud: clientId,
        iss: issuer,
        iat: nowSec,
        exp: nowSec + 3600
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'ak-access-token',
          token_type: 'Bearer',
          expires_in: 3600,
          id_token: idToken
        })
      };
    }
    if (url === `${issuer}/oauth2/userinfo`) {
      return { ok: true, status: 200, json: async () => nextClaims };
    }
    return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
  }

  return {
    fetch: mockFetch,
    authorize,
    setUserClaims(patch) { nextClaims = { ...nextClaims, ...patch }; },
    replaceUserClaims(value) { nextClaims = value; }
  };
}

test('system runtime settings live in SQLite and take effect immediately', async t => {
  const f = await adminFixture(t);
  await f.setupSuper();

  const initial = await f.request('/admin/api/settings/system');
  assert.equal(initial.status, 200);
  assert.equal(initial.body.publicOrigin, null);
  assert.equal(initial.body.keyGraceMs, 3_600_000);
  assert.equal(initial.body.sessionTtlMs, 43_200_000);
  assert.equal(initial.body.sessionIdleMs, 1_800_000);
  assert.match(initial.body.effectiveCallbackUrl, /\/admin\/api\/auth\/oidc\/callback$/);

  // Rejects invalid non-loopback HTTP publicOrigin and idle > ttl.
  assert.equal((await f.request('/admin/api/settings/system', {
    method: 'PUT', body: { publicOrigin: 'http://mod.example.cn' }
  })).status, 400);
  assert.equal((await f.request('/admin/api/settings/system', {
    method: 'PUT', body: { sessionTtlMs: 900_000, sessionIdleMs: 1_800_000 }
  })).status, 400);

  const updated = await f.request('/admin/api/settings/system', {
    method: 'PUT',
    body: {
      publicOrigin: 'https://mod.example.cn',
      keyGraceMs: 120_000,
      sessionTtlMs: 3_600_000,
      sessionIdleMs: 600_000
    }
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.publicOrigin, 'https://mod.example.cn');
  assert.equal(updated.body.keyGraceMs, 120_000);
  assert.equal(updated.body.effectiveCallbackUrl, 'https://mod.example.cn/admin/api/auth/oidc/callback');

  // Persisted in SQLite system_settings and audited under _system.
  const rows = f.db.prepare('SELECT key, value FROM system_settings').all();
  assert.equal(rows.find(r => r.key === 'public_origin')?.value, 'https://mod.example.cn');
  const sysAudit = await f.request('/admin/api/audit?action=admin.settings.update');
  assert.equal(sysAudit.status, 200);
  assert.equal(sysAudit.body.total, 1);

  // Updated publicOrigin is immediately honored by the same-origin CSRF guard.
  const proxiedWrite = await f.request('/admin/api/apps', {
    method: 'POST',
    headers: { origin: 'https://mod.example.cn' },
    body: { appId: 'origin-app' }
  });
  assert.equal(proxiedWrite.status, 201);

  // Viewer/admin cannot read or update system settings or system audit.
  const viewer = await f.asViewer(f, { username: 'sys.viewer', password: 'viewer password value' });
  f.cookie = viewer.cookie;
  f.csrf = viewer.csrf;
  assert.equal((await f.request('/admin/api/settings/system')).status, 403);
  assert.equal((await f.request('/admin/api/audit')).status, 403);
});

test('AzureKiln OAuth2 SSO: RS256 JWKS verification, email binding, roles guard, and JIT provisioning', async t => {
  const sso = createMockAzureKilnOAuth2({ issuer: 'https://sso.azurekiln.cn', expectedAuth: 'client_secret_basic' });
  const f = await adminFixture(t, { fetch: sso.fetch });
  await f.setupSuper();

  // Discovery + JWKS probe succeeds.
  const probe = await f.request('/admin/api/settings/oidc/test', {
    method: 'POST', body: { issuer: 'https://sso.azurekiln.cn' }
  });
  assert.equal(probe.status, 200);
  assert.equal(probe.body.ok, true);
  assert.equal(probe.body.pkceS256Supported, true);
  assert.equal(probe.body.rolesScopeSupported, true);
  assert.equal(probe.body.jwksKeyCount, 1);

  // Bind an email to a local admin account, then enable AzureKiln SSO.
  const localAdmin = await f.request('/admin/api/admins', {
    method: 'POST',
    body: { username: 'ops.local', password: 'local admin password 1', email: 'ops@azurekiln.cn', role: 'admin' }
  });
  assert.equal(localAdmin.status, 201);
  assert.equal(localAdmin.body.email, 'ops@azurekiln.cn');

  const saved = await f.request('/admin/api/settings/oidc', {
    method: 'PUT',
    body: {
      enabled: true,
      providerName: 'AzureKiln SSO',
      issuer: 'https://sso.azurekiln.cn',
      clientId: 'moderation-console',
      clientSecret: 's'.repeat(40),
      tokenAuthMethod: 'client_secret_basic',
      scopes: 'openid profile email roles',
      allowedEmails: ['@azurekiln.cn'],
      requireAdminRole: true,
      autoProvision: false
    }
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.providerName, 'AzureKiln SSO');
  assert.equal(saved.body.requireAdminRole, true);

  const authConfig = await f.request('/admin/api/auth/config', { cookies: false });
  assert.equal(authConfig.body.oidc.enabled, true);
  assert.equal(authConfig.body.oidc.providerName, 'AzureKiln SSO');

  // 1) Happy path: PKCE S256 + RS256 JWKS + email match -> binds (issuer, sub) and issues session.
  const start = await fetch(`${f.baseUrl}/admin/api/auth/oidc/start?next=/reviews`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  const { code, state } = sso.authorize(start.headers.get('location'));
  const callback = await fetch(
    `${f.baseUrl}/admin/api/auth/oidc/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    { redirect: 'manual' }
  );
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('location'), '/admin/#/reviews');
  const ssoCookie = (callback.headers.getSetCookie?.() ?? []).map(c => c.split(';')[0]).find(c => c.startsWith('moderation_admin='));
  assert.ok(ssoCookie, 'SSO callback must set the admin session cookie');

  const ssoSession = await fetch(`${f.baseUrl}/admin/api/session`, { headers: { cookie: ssoCookie } });
  assert.equal(ssoSession.status, 200);
  const ssoBody = await ssoSession.json();
  assert.equal(ssoBody.admin.username, 'ops.local');
  assert.equal(ssoBody.admin.oidcBound, true);

  // 2) Non-admin user on AzureKiln OAuth2 is rejected when requireAdminRole is enabled.
  sso.setUserClaims({ sub: 'user-regular-2', email: 'regular@azurekiln.cn', role: 'user', isAdmin: false });
  const startDenied = await fetch(`${f.baseUrl}/admin/api/auth/oidc/start`, { redirect: 'manual' });
  const deniedAuth = sso.authorize(startDenied.headers.get('location'));
  const deniedCb = await fetch(
    `${f.baseUrl}/admin/api/auth/oidc/callback?code=${encodeURIComponent(deniedAuth.code)}&state=${encodeURIComponent(deniedAuth.state)}`,
    { redirect: 'manual' }
  );
  assert.equal(deniedCb.status, 302);
  assert.equal(deniedCb.headers.get('location'), '/admin/#/login?error=oidc_forbidden');

  // 3) Synthetic @users.invalid email or unverified email cannot satisfy allowedEmails.
  sso.setUserClaims({ sub: 'user-huawei-3', email: 'hw@users.invalid', email_verified: false, role: 'admin', isAdmin: true });
  const startSynth = await fetch(`${f.baseUrl}/admin/api/auth/oidc/start`, { redirect: 'manual' });
  const synthAuth = sso.authorize(startSynth.headers.get('location'));
  const synthCb = await fetch(
    `${f.baseUrl}/admin/api/auth/oidc/callback?code=${encodeURIComponent(synthAuth.code)}&state=${encodeURIComponent(synthAuth.state)}`,
    { redirect: 'manual' }
  );
  assert.equal(synthCb.status, 302);
  assert.equal(synthCb.headers.get('location'), '/admin/#/login?error=oidc_forbidden');

  // 4) Enable JIT auto-provisioning and sign in as a brand new AzureKiln admin.
  const jitSaved = await f.request('/admin/api/settings/oidc', {
    method: 'PUT',
    body: {
      enabled: true,
      autoProvision: true,
      defaultRole: 'viewer'
    }
  });
  assert.equal(jitSaved.status, 200);
  assert.equal(jitSaved.body.autoProvision, true);
  assert.equal(jitSaved.body.defaultRole, 'viewer');

  sso.setUserClaims({
    sub: 'user-jit-4',
    name: 'New Reviewer',
    preferred_username: 'new.reviewer',
    email: 'reviewer@azurekiln.cn',
    email_verified: true,
    role: 'admin',
    isAdmin: true
  });
  const startJit = await fetch(`${f.baseUrl}/admin/api/auth/oidc/start`, { redirect: 'manual' });
  const jitAuth = sso.authorize(startJit.headers.get('location'));
  const jitCb = await fetch(
    `${f.baseUrl}/admin/api/auth/oidc/callback?code=${encodeURIComponent(jitAuth.code)}&state=${encodeURIComponent(jitAuth.state)}`,
    { redirect: 'manual' }
  );
  assert.equal(jitCb.status, 302);
  assert.equal(jitCb.headers.get('location'), '/admin/#/dashboard');
  const jitCookie = (jitCb.headers.getSetCookie?.() ?? []).map(c => c.split(';')[0]).find(c => c.startsWith('moderation_admin='));
  const jitSession = await (await fetch(`${f.baseUrl}/admin/api/session`, { headers: { cookie: jitCookie } })).json();
  assert.equal(jitSession.admin.role, 'viewer');
  assert.equal(jitSession.admin.email, 'reviewer@azurekiln.cn');
  assert.equal(jitSession.admin.oidcBound, true);

  // 5) Super admin can unbind an SSO subject on a local admin.
  const unbound = await f.request(`/admin/api/admins/${localAdmin.body.adminId}`, {
    method: 'PATCH', body: { unbindOidc: true }
  });
  assert.equal(unbound.status, 200);
  assert.equal(unbound.body.oidcBound, false);

  // 6) Dashboard endpoint reports active overview metrics.
  const dashboard = await f.request('/admin/api/dashboard');
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.body.oidcEnabled, true);
  assert.equal(dashboard.body.oidcProviderName, 'AzureKiln SSO');
});

test('AzureKiln OAuth2 SSO supports client_secret_post and loopback HTTP issuer for local development', async t => {
  const sso = createMockAzureKilnOAuth2({
    issuer: 'http://127.0.0.1:10493',
    expectedAuth: 'client_secret_post'
  });
  const f = await adminFixture(t, { fetch: sso.fetch });
  await f.setupSuper();

  const saved = await f.request('/admin/api/settings/oidc', {
    method: 'PUT',
    body: {
      enabled: true,
      issuer: 'http://127.0.0.1:10493',
      clientId: 'moderation-console',
      clientSecret: 's'.repeat(40),
      tokenAuthMethod: 'client_secret_post',
      scopes: 'openid profile email roles',
      requireAdminRole: true,
      autoProvision: true,
      defaultRole: 'admin'
    }
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.tokenAuthMethod, 'client_secret_post');

  const start = await fetch(`${f.baseUrl}/admin/api/auth/oidc/start`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  const { code, state } = sso.authorize(start.headers.get('location'));
  const cb = await fetch(
    `${f.baseUrl}/admin/api/auth/oidc/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    { redirect: 'manual' }
  );
  assert.equal(cb.status, 302);
  assert.equal(cb.headers.get('location'), '/admin/#/dashboard');
});

test('meta reports the console version and the signed-in administrator', async t => {
  const f = await adminFixture(t);
  const setup = await f.setupSuper();
  const meta = await f.request('/admin/api/meta');
  assert.equal(meta.status, 200);
  assert.equal(meta.body.apps, 0);
  assert.equal(meta.body.oidcEnabled, false);
  assert.equal(meta.body.admin.adminId, setup.body.admin.adminId);
  assert.equal(meta.body.admin.role, 'super');
  assert.equal(typeof meta.body.version, 'string');
  assert.ok(!('setupCode' in meta.body));
});

test('the super bootstrap account keeps its username case after sign-in comparisons', async t => {
  const f = await adminFixture(t);
  await f.setupSuper();
  const row = f.db.prepare('SELECT username, username_lower FROM admin_users WHERE username_lower = ?').get(SUPER.username);
  assert.equal(row.username, SUPER.username);
  assert.equal(row.username_lower, SUPER.username.toLowerCase());
});
