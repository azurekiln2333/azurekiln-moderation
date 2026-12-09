import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { generateToken } from './crypto.js';

const STATE_TTL_MS = 600_000;
const DISCOVERY_TTL_MS = 3_600_000;
const JWKS_TTL_MS = 3_600_000;
const FETCH_TIMEOUT_MS = 10_000;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const TOKEN_AUTH_METHODS = ['client_secret_basic', 'client_secret_post'];
const DEFAULT_ROLES = ['super', 'admin', 'viewer'];
const DEFAULT_PROVIDER_NAME = 'AzureKiln SSO';
const SYNTHETIC_EMAIL_SUFFIX = '@users.invalid';

const JWT_ALGORITHMS = {
  RS256: { digest: 'RSA-SHA256', kty: 'RSA' },
  RS384: { digest: 'RSA-SHA384', kty: 'RSA' },
  RS512: { digest: 'RSA-SHA512', kty: 'RSA' },
  ES256: { digest: 'SHA256', kty: 'EC', dsaEncoding: 'ieee-p1363' }
};

function isLoopbackHost(hostname) {
  return LOOPBACK_HOSTS.has(String(hostname ?? '').toLowerCase());
}

/**
 * OIDC / AzureKiln OAuth2 SSO integration (contract §5.5).
 *
 * Uses standard OIDC Discovery + Authorization Code + S256 PKCE + state + nonce,
 * supports both `client_secret_basic` and `client_secret_post` token authentication,
 * verifies RS256/ES256 ID-token signatures via JWKS when `jwks_uri` is published
 * (as AzureKiln OAuth2 does at `/.well-known/jwks.json`), optionally enriches claims
 * from `userinfo_endpoint`, guards against synthetic (`@users.invalid`) and unverified
 * emails, and supports AzureKiln's `roles` scope (`role === 'admin'` / `isAdmin`).
 */
export function initializeOidc(ctx, options = {}) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const nowMs = () => new Date(ctx.now()).getTime();
  const discoveryCache = new Map();
  const jwksCache = new Map();

  const readSettings = ctx.db.prepare("SELECT * FROM oidc_settings WHERE id = 'default'");
  const upsertSettings = ctx.db.prepare(`INSERT INTO oidc_settings
    (id, enabled, issuer, client_id, client_secret, allowed_emails, scopes, created_at, updated_at,
     provider_name, token_auth_method, require_admin_role, auto_provision, default_role)
    VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      enabled = excluded.enabled,
      issuer = excluded.issuer,
      client_id = excluded.client_id,
      client_secret = excluded.client_secret,
      allowed_emails = excluded.allowed_emails,
      scopes = excluded.scopes,
      updated_at = excluded.updated_at,
      provider_name = excluded.provider_name,
      token_auth_method = excluded.token_auth_method,
      require_admin_role = excluded.require_admin_role,
      auto_provision = excluded.auto_provision,
      default_role = excluded.default_role`);
  const deleteSettings = ctx.db.prepare("DELETE FROM oidc_settings WHERE id = 'default'");

  const putState = ctx.db.prepare(`INSERT INTO oidc_states
    (state_hash, code_verifier, nonce, return_to, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`);
  const takeState = ctx.db.prepare('DELETE FROM oidc_states WHERE state_hash = ? RETURNING *');

  function parseAllowlist(value) {
    return String(value ?? '')
      .split(/[\s,]+/)
      .map(entry => entry.trim().normalize('NFKC').toLowerCase())
      .filter(Boolean);
  }

  function settings() {
    const row = readSettings.get();
    if (!row) return null;
    return {
      enabled: row.enabled === 1,
      providerName: row.provider_name || DEFAULT_PROVIDER_NAME,
      issuer: row.issuer,
      clientId: row.client_id,
      clientSecret: row.client_secret,
      tokenAuthMethod: TOKEN_AUTH_METHODS.includes(row.token_auth_method) ? row.token_auth_method : 'client_secret_basic',
      allowedEmails: parseAllowlist(row.allowed_emails),
      scopes: row.scopes,
      requireAdminRole: row.require_admin_role === 1,
      autoProvision: row.auto_provision === 1,
      defaultRole: DEFAULT_ROLES.includes(row.default_role) ? row.default_role : 'admin',
      updatedAt: row.updated_at
    };
  }

  /** The active configuration, or null when OIDC must not be offered at all. */
  function active() {
    const current = settings();
    if (!current || !current.enabled || !current.issuer || !current.clientId) return null;
    if (current.allowedEmails.length === 0 && !current.requireAdminRole) return null;
    return current;
  }

  function publicSettings() {
    const current = settings();
    if (!current) {
      return {
        enabled: false,
        configurable: false,
        providerName: DEFAULT_PROVIDER_NAME,
        tokenAuthMethod: 'client_secret_basic',
        scopes: 'openid profile email',
        allowedEmails: [],
        requireAdminRole: false,
        autoProvision: false,
        defaultRole: 'admin'
      };
    }
    return {
      enabled: current.enabled,
      configurable: true,
      providerName: current.providerName,
      issuer: current.issuer,
      clientId: current.clientId,
      clientSecretSet: typeof current.clientSecret === 'string' && current.clientSecret.length > 0,
      tokenAuthMethod: current.tokenAuthMethod,
      allowedEmails: current.allowedEmails,
      scopes: current.scopes,
      requireAdminRole: current.requireAdminRole,
      autoProvision: current.autoProvision,
      defaultRole: current.defaultRole,
      updatedAt: current.updatedAt
    };
  }

  /**
   * Validates an OIDC issuer or endpoint URL.
   * Non-loopback URLs must use HTTPS without embedded credentials; loopback hosts
   * may use HTTP so local development against `azurekiln-oauth2` (127.0.0.1:10493) works.
   */
  function endpointUrl(value, name) {
    let url;
    try {
      url = new URL(String(value));
    } catch {
      throw ctx.httpError(400, 'invalid_request', `${name} must be an absolute URL`);
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
      throw ctx.httpError(400, 'invalid_request', `${name} must be an HTTP(S) URL without credentials`);
    }
    if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
      throw ctx.httpError(400, 'invalid_request', `${name} must be an HTTPS URL without credentials`);
    }
    return url;
  }

  /**
   * Redirect URIs must be absolute and credential-free. HTTPS is required except
   * for loopback hosts, which is how a local http console is reached.
   */
  function redirectUrl(value) {
    let url;
    try {
      url = new URL(String(value));
    } catch {
      throw ctx.httpError(400, 'invalid_request', 'redirectUri must be an absolute URL');
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
      throw ctx.httpError(400, 'invalid_request', 'redirectUri must be an HTTP(S) URL without credentials');
    }
    if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
      throw ctx.httpError(400, 'invalid_request', 'redirectUri must use HTTPS unless it points at loopback');
    }
    return url;
  }

  function fetchWithTimeout(url, init = {}) {
    return fetchImpl(url, {
      ...init,
      redirect: 'error',
      signal: init.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
  }

  async function discovery(issuer, { forceRefresh = false } = {}) {
    const normalizedIssuer = issuer.replace(/\/+$/, '');
    const cached = !forceRefresh ? discoveryCache.get(normalizedIssuer) : null;
    if (cached && cached.expiresAt > nowMs()) return cached.document;
    const url = `${normalizedIssuer}/.well-known/openid-configuration`;
    let response;
    try {
      response = await fetchWithTimeout(url, { headers: { accept: 'application/json' } });
    } catch {
      throw ctx.httpError(400, 'invalid_request', 'OIDC discovery failed');
    }
    if (!response.ok) throw ctx.httpError(400, 'invalid_request', 'OIDC discovery failed');
    let document;
    try {
      document = await response.json();
    } catch {
      throw ctx.httpError(400, 'invalid_request', 'OIDC discovery failed');
    }
    if (!document || typeof document.issuer !== 'string' ||
        typeof document.authorization_endpoint !== 'string' || typeof document.token_endpoint !== 'string') {
      throw ctx.httpError(400, 'invalid_request', 'OIDC discovery failed');
    }
    const endpoints = [document.authorization_endpoint, document.token_endpoint];
    if (document.userinfo_endpoint !== undefined) endpoints.push(document.userinfo_endpoint);
    if (document.jwks_uri !== undefined) endpoints.push(document.jwks_uri);
    for (const endpoint of endpoints) {
      try {
        endpointUrl(endpoint, 'endpoint');
      } catch {
        throw ctx.httpError(400, 'invalid_request', 'OIDC discovery failed');
      }
    }
    discoveryCache.set(normalizedIssuer, { document, expiresAt: nowMs() + DISCOVERY_TTL_MS });
    return document;
  }

  async function loadJwks(jwksUri, { forceRefresh = false } = {}) {
    const cached = !forceRefresh ? jwksCache.get(jwksUri) : null;
    if (cached && cached.expiresAt > nowMs()) return cached.keys;
    let response;
    try {
      response = await fetchWithTimeout(jwksUri, { headers: { accept: 'application/json' } });
    } catch {
      throw ctx.httpError(502, 'upstream_error', 'OIDC JWKS fetch failed');
    }
    if (!response.ok) throw ctx.httpError(502, 'upstream_error', 'OIDC JWKS fetch failed');
    let body;
    try {
      body = await response.json();
    } catch {
      throw ctx.httpError(502, 'upstream_error', 'OIDC JWKS response is malformed');
    }
    if (!body || !Array.isArray(body.keys)) {
      throw ctx.httpError(502, 'upstream_error', 'OIDC JWKS response is malformed');
    }
    jwksCache.set(jwksUri, { keys: body.keys, expiresAt: nowMs() + JWKS_TTL_MS });
    return body.keys;
  }

  function matchJwk(keys, header, spec) {
    const compatible = keys.filter(key => {
      if (!key || typeof key !== 'object') return false;
      if (key.kty !== spec.kty) return false;
      if (key.use && key.use !== 'sig') return false;
      if (key.alg && key.alg !== header.alg) return false;
      return true;
    });
    if (header.kid) {
      return compatible.filter(key => key.kid === header.kid);
    }
    return compatible;
  }

  async function verifyIdToken(idToken, document) {
    const parsed = decodeJwtParts(idToken);
    if (!parsed) throw ctx.httpError(401, 'unauthorized', 'OIDC ID token is malformed');
    if (document.jwks_uri) {
      const spec = JWT_ALGORITHMS[parsed.header?.alg];
      if (!spec) throw ctx.httpError(401, 'unauthorized', 'Unsupported OIDC ID token algorithm');
      const signingInput = Buffer.from(`${parsed.encodedHeader}.${parsed.encodedPayload}`, 'utf8');
      const signature = Buffer.from(parsed.encodedSignature, 'base64url');

      const tryVerify = keys => {
        for (const jwk of matchJwk(keys, parsed.header, spec)) {
          try {
            const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
            const keyArg = spec.dsaEncoding ? { key: publicKey, dsaEncoding: spec.dsaEncoding } : publicKey;
            if (verifySignature(spec.digest, signingInput, keyArg, signature)) return true;
          } catch {
            // Try the next matching key in the JWK set.
          }
        }
        return false;
      };

      let keys = await loadJwks(document.jwks_uri);
      let verified = tryVerify(keys);
      if (!verified) {
        // Refresh once to pick up rotated RSA keys (e.g., OIDC_PREVIOUS_JWKS_FILE rotation).
        keys = await loadJwks(document.jwks_uri, { forceRefresh: true });
        verified = tryVerify(keys);
      }
      if (!verified) {
        throw ctx.httpError(401, 'unauthorized', 'OIDC ID token signature verification failed');
      }
    }
    return parsed.payload;
  }

  async function fetchUserInfo(userinfoEndpoint, accessToken) {
    if (!userinfoEndpoint || typeof accessToken !== 'string' || !accessToken) return null;
    try {
      const response = await fetchWithTimeout(userinfoEndpoint, {
        headers: { accept: 'application/json', authorization: `Bearer ${accessToken}` }
      });
      if (!response.ok) return null;
      const payload = await response.json();
      return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
    } catch {
      return null;
    }
  }

  function digest(value) {
    return createHash('sha256').update(value).digest('hex');
  }

  function challengeFor(verifier) {
    return createHash('sha256').update(verifier).digest('base64url');
  }

  function isSyntheticEmail(email) {
    return typeof email === 'string' && email.toLowerCase().endsWith(SYNTHETIC_EMAIL_SUFFIX);
  }

  function matchesAllowlist(email, allowed) {
    if (allowed.includes('*')) return true;
    const normalized = String(email ?? '').normalize('NFKC').toLowerCase();
    if (!normalized || isSyntheticEmail(normalized)) return false;
    return allowed.some(entry => (entry.startsWith('@') ? normalized.endsWith(entry) : normalized === entry));
  }

  function normalizeScopes(value) {
    return String(value ?? '')
      .split(/\s+/)
      .map(item => item.trim())
      .filter(Boolean)
      .join(' ');
  }

  return {
    enabled: () => active() !== null,
    settings,
    publicSettings,
    async testConnection({ issuer }) {
      const cleanIssuer = endpointUrl(issuer, 'issuer').href.replace(/\/+$/, '');
      const document = await discovery(cleanIssuer, { forceRefresh: true });
      let jwksKeyCount = null;
      if (document.jwks_uri) {
        const keys = await loadJwks(document.jwks_uri, { forceRefresh: true });
        jwksKeyCount = keys.length;
      }
      const codeMethods = Array.isArray(document.code_challenge_methods_supported) ? document.code_challenge_methods_supported : [];
      const scopesSupported = Array.isArray(document.scopes_supported) ? document.scopes_supported : [];
      const tokenAuthMethodsSupported = Array.isArray(document.token_endpoint_auth_methods_supported)
        ? document.token_endpoint_auth_methods_supported : [];
      return {
        ok: true,
        issuer: document.issuer,
        authorizationEndpoint: document.authorization_endpoint,
        tokenEndpoint: document.token_endpoint,
        userinfoEndpoint: document.userinfo_endpoint ?? null,
        jwksUri: document.jwks_uri ?? null,
        jwksKeyCount,
        pkceS256Supported: codeMethods.length === 0 || codeMethods.includes('S256'),
        scopesSupported,
        tokenAuthMethodsSupported,
        rolesScopeSupported: scopesSupported.includes('roles')
      };
    },
    async save({ enabled, providerName, issuer, clientId, clientSecret, tokenAuthMethod,
      allowedEmails, scopes, requireAdminRole, autoProvision, defaultRole, redirectUri }) {
      const existing = settings();
      const nextProviderName = providerName === undefined
        ? (existing?.providerName ?? DEFAULT_PROVIDER_NAME)
        : String(providerName ?? '').trim();
      const nextIssuer = issuer === undefined
        ? existing?.issuer
        : (issuer === null || issuer === '' ? null : endpointUrl(issuer, 'issuer').href.replace(/\/+$/, ''));
      const nextClientId = clientId === undefined ? existing?.clientId : clientId;
      // An omitted secret preserves the stored one; null or '' clears it.
      const nextSecret = clientSecret === undefined ? (existing?.clientSecret ?? '') : (clientSecret ?? '');
      const nextTokenAuth = tokenAuthMethod === undefined
        ? (existing?.tokenAuthMethod ?? 'client_secret_basic')
        : tokenAuthMethod;
      const nextScopes = scopes === undefined
        ? (existing?.scopes ?? 'openid email profile')
        : normalizeScopes(scopes);
      const nextAllowed = allowedEmails === undefined
        ? (existing?.allowedEmails ?? [])
        : parseAllowlist(Array.isArray(allowedEmails) ? allowedEmails.join(' ') : allowedEmails);
      const nextEnabled = enabled === undefined ? (existing?.enabled ?? false) : enabled;
      const nextRequireAdminRole = requireAdminRole === undefined
        ? (existing?.requireAdminRole ?? false)
        : requireAdminRole;
      const nextAutoProvision = autoProvision === undefined
        ? (existing?.autoProvision ?? false)
        : autoProvision;
      const nextDefaultRole = defaultRole === undefined
        ? (existing?.defaultRole ?? 'admin')
        : defaultRole;

      if (typeof nextProviderName !== 'string' || nextProviderName.length === 0 || nextProviderName.length > 64) {
        throw ctx.httpError(400, 'invalid_request', 'providerName must be 1..64 characters');
      }
      if (typeof nextClientId !== 'string' || !nextClientId) {
        throw ctx.httpError(400, 'invalid_request', 'clientId is required');
      }
      if (typeof nextSecret !== 'string') throw ctx.httpError(400, 'invalid_request', 'clientSecret must be a string');
      if (!TOKEN_AUTH_METHODS.includes(nextTokenAuth)) {
        throw ctx.httpError(400, 'invalid_request', 'tokenAuthMethod must be client_secret_basic or client_secret_post');
      }
      if (typeof nextScopes !== 'string' || nextScopes.length === 0) {
        throw ctx.httpError(400, 'invalid_request', 'scopes must be a non-empty string');
      }
      if (typeof nextEnabled !== 'boolean') throw ctx.httpError(400, 'invalid_request', 'enabled must be a boolean');
      if (typeof nextRequireAdminRole !== 'boolean') {
        throw ctx.httpError(400, 'invalid_request', 'requireAdminRole must be a boolean');
      }
      if (typeof nextAutoProvision !== 'boolean') {
        throw ctx.httpError(400, 'invalid_request', 'autoProvision must be a boolean');
      }
      if (!DEFAULT_ROLES.includes(nextDefaultRole)) {
        throw ctx.httpError(400, 'invalid_request', 'defaultRole must be super, admin, or viewer');
      }
      if (nextEnabled) {
        if (!nextIssuer) throw ctx.httpError(400, 'invalid_request', 'issuer is required to enable OIDC');
        if (!nextScopes.split(' ').includes('openid')) {
          throw ctx.httpError(400, 'invalid_request', 'scopes must include openid');
        }
        if (nextAllowed.length === 0 && !nextRequireAdminRole) {
          throw ctx.httpError(400, 'invalid_request',
            'at least one allowed email or @domain is required (or enable requireAdminRole)');
        }
        if (redirectUri !== undefined) redirectUrl(redirectUri);
        await discovery(nextIssuer, { forceRefresh: true });
      }
      const at = ctx.now();
      upsertSettings.run(
        Number(nextEnabled), nextIssuer ?? '', nextClientId, nextSecret,
        nextAllowed.join(' '), nextScopes, existing ? (readSettings.get()?.created_at ?? at) : at, at,
        nextProviderName, nextTokenAuth, Number(nextRequireAdminRole), Number(nextAutoProvision), nextDefaultRole
      );
      discoveryCache.clear();
      jwksCache.clear();
      return publicSettings();
    },
    clear() {
      deleteSettings.run();
      discoveryCache.clear();
      jwksCache.clear();
    },
    /** Builds the authorization redirect and remembers state/PKCE/nonce server-side. */
    async beginAuthorization({ redirectUri = null, returnTo = null } = {}) {
      const current = active();
      if (!current) throw ctx.httpError(404, 'not_found', 'not_configured');
      const document = await discovery(current.issuer);
      const state = generateToken(24);
      const nonce = generateToken(24);
      const verifier = generateToken(48);
      const createdAt = ctx.now();
      putState.run(digest(state), verifier, nonce, returnTo, createdAt,
        new Date(nowMs() + STATE_TTL_MS).toISOString());
      const url = new URL(document.authorization_endpoint);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', current.clientId);
      if (redirectUri) url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('scope', current.scopes);
      url.searchParams.set('state', state);
      url.searchParams.set('nonce', nonce);
      url.searchParams.set('code_challenge', challengeFor(verifier));
      url.searchParams.set('code_challenge_method', 'S256');
      return { authorizationUrl: url.href, state };
    },
    /** One-time state consumption; returns `{codeVerifier, nonce, returnTo}`. */
    consumeState(state) {
      if (typeof state !== 'string' || state.length === 0 || state.length > 128) return null;
      const row = takeState.get(digest(state));
      if (!row) return null;
      if (new Date(row.expires_at).getTime() <= nowMs()) return null;
      return { codeVerifier: row.code_verifier, nonce: row.nonce, returnTo: row.return_to };
    },
    /** Exchanges the code, verifies signature + claims, and checks access rules. */
    async completeLogin({ code, codeVerifier, nonce, redirectUri = null }) {
      const current = active();
      if (!current) throw ctx.httpError(404, 'not_found', 'not_configured');
      const document = await discovery(current.issuer);
      const form = new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: codeVerifier });
      if (redirectUri) form.set('redirect_uri', redirectUri);
      const headers = { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' };
      if (current.clientSecret) {
        if (current.tokenAuthMethod === 'client_secret_post') {
          form.set('client_id', current.clientId);
          form.set('client_secret', current.clientSecret);
        } else {
          headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(current.clientId)}:${encodeURIComponent(current.clientSecret)}`).toString('base64')}`;
        }
      } else {
        form.set('client_id', current.clientId);
      }
      let response;
      try {
        response = await fetchWithTimeout(document.token_endpoint, { method: 'POST', headers, body: form });
      } catch {
        throw ctx.httpError(502, 'upstream_error', 'OIDC token exchange failed');
      }
      if (!response.ok) throw ctx.httpError(401, 'unauthorized', 'OIDC token exchange rejected');
      let tokens;
      try {
        tokens = await response.json();
      } catch {
        throw ctx.httpError(401, 'unauthorized', 'OIDC token exchange rejected');
      }
      const idClaims = await verifyIdToken(tokens?.id_token, document);
      const normalizedDocIssuer = document.issuer.replace(/\/+$/, '');
      const normalizedClaimIssuer = typeof idClaims.iss === 'string' ? idClaims.iss.replace(/\/+$/, '') : '';
      if (normalizedClaimIssuer !== normalizedDocIssuer && normalizedClaimIssuer !== current.issuer.replace(/\/+$/, '')) {
        throw ctx.httpError(401, 'unauthorized', 'OIDC issuer mismatch');
      }
      const audience = Array.isArray(idClaims.aud) ? idClaims.aud : [idClaims.aud];
      if (!audience.includes(current.clientId)) throw ctx.httpError(401, 'unauthorized', 'OIDC audience mismatch');
      if (typeof idClaims.exp !== 'number' || idClaims.exp * 1000 <= nowMs()) {
        throw ctx.httpError(401, 'unauthorized', 'OIDC ID token expired');
      }
      if (typeof idClaims.nbf === 'number' && idClaims.nbf * 1000 > nowMs() + 60_000) {
        throw ctx.httpError(401, 'unauthorized', 'OIDC ID token is not yet valid');
      }
      if (nonce !== null && nonce !== undefined && idClaims.nonce !== nonce) {
        throw ctx.httpError(401, 'unauthorized', 'OIDC nonce mismatch');
      }
      const sub = typeof idClaims.sub === 'string' ? idClaims.sub.trim() : '';
      if (!sub || sub.length > 255) {
        throw ctx.httpError(401, 'unauthorized', 'OIDC subject is missing');
      }

      let claims = { ...idClaims };
      const needsUserInfo = Boolean(document.userinfo_endpoint && tokens?.access_token) && (
        !claims.email || (current.requireAdminRole && claims.role === undefined && claims.isAdmin === undefined)
      );
      if (needsUserInfo) {
        const userinfo = await fetchUserInfo(document.userinfo_endpoint, tokens.access_token);
        if (userinfo && userinfo.sub === sub) {
          claims = { ...userinfo, ...claims, email: claims.email ?? userinfo.email,
            email_verified: claims.email_verified ?? userinfo.email_verified,
            name: claims.name ?? userinfo.name,
            preferred_username: claims.preferred_username ?? userinfo.preferred_username ?? userinfo.username,
            role: claims.role ?? userinfo.role,
            isAdmin: claims.isAdmin ?? userinfo.isAdmin };
        }
      }

      const rawEmail = String(claims.email ?? '').normalize('NFKC').trim().toLowerCase();
      const emailUsable = Boolean(rawEmail) && !isSyntheticEmail(rawEmail) && claims.email_verified !== false;
      const email = emailUsable ? rawEmail : '';

      const ssoIsAdmin = String(claims.role ?? '').toLowerCase() === 'admin' || claims.isAdmin === true;
      if (current.requireAdminRole && !ssoIsAdmin) {
        throw ctx.httpError(403, 'forbidden', 'SSO account does not have administrator role');
      }
      if (current.allowedEmails.length > 0 && !matchesAllowlist(email, current.allowedEmails)) {
        throw ctx.httpError(403, 'forbidden', 'OIDC account is not allowed');
      }

      return {
        sub,
        issuer: normalizedDocIssuer,
        email,
        preferredUsername: typeof (claims.preferred_username ?? claims.username) === 'string'
          ? String(claims.preferred_username ?? claims.username).trim() : null,
        displayName: typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : null,
        ssoIsAdmin,
        claims,
        settings: current
      };
    },
    cleanup(cutoff) {
      return Number(ctx.db.prepare('DELETE FROM oidc_states WHERE expires_at < ?').run(cutoff).changes);
    }
  };
}

export function decodeJwtParts(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some(part => part.length === 0)) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!header || typeof header !== 'object' || Array.isArray(header)) return null;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    return {
      header,
      payload,
      encodedHeader: parts[0],
      encodedPayload: parts[1],
      encodedSignature: parts[2]
    };
  } catch {
    return null;
  }
}

export function decodeJwtPayload(token) {
  return decodeJwtParts(token)?.payload ?? null;
}
