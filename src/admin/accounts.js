import { randomBytes, randomUUID } from 'node:crypto';
import { generateToken, hashPassword, PASSWORD_MAX, PASSWORD_MIN, sha256Hex, verifyPassword } from './crypto.js';

const USERNAME = /^[A-Za-z0-9._@-]{3,64}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES = ['super', 'admin', 'viewer'];
const STATUSES = ['active', 'disabled'];

export function assertUsername(value) {
  if (typeof value !== 'string' || !USERNAME.test(value)) {
    throw Object.assign(new Error('username must be 3..64 characters of A-Z a-z 0-9 . _ @ -'), {
      status: 400, error: 'invalid_request'
    });
  }
  return value;
}

export function assertPassword(value) {
  if (typeof value !== 'string' || [...value].length < PASSWORD_MIN || [...value].length > PASSWORD_MAX) {
    throw Object.assign(new Error(`password must be ${PASSWORD_MIN}..${PASSWORD_MAX} characters`), {
      status: 400, error: 'invalid_request'
    });
  }
  return value;
}

export function normalizeEmail(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw Object.assign(new Error('email must be a string'), { status: 400, error: 'invalid_request' });
  }
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > 254 || !EMAIL.test(trimmed)) {
    throw Object.assign(new Error('email must be a valid email address'), { status: 400, error: 'invalid_request' });
  }
  return trimmed;
}

function lower(value) {
  return String(value).normalize('NFKC').toLowerCase();
}

export function publicUser(row) {
  if (!row) return null;
  return {
    adminId: row.admin_id,
    username: row.username,
    displayName: row.display_name,
    email: row.email ?? null,
    role: row.role,
    status: row.status,
    oidcBound: Boolean(row.oidc_issuer && row.oidc_sub),
    oidcIssuer: row.oidc_issuer ?? null,
    oidcSub: row.oidc_sub ?? null,
    mustChangePassword: row.must_change_password === 1,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/** Data access for `admin_users`. Every method is synchronous like `ctx.db`. */
export function initializeAccounts(ctx) {
  const byId = ctx.db.prepare('SELECT * FROM admin_users WHERE admin_id = ?');
  const byLower = ctx.db.prepare('SELECT * FROM admin_users WHERE username_lower = ?');
  const byEmailLower = ctx.db.prepare('SELECT * FROM admin_users WHERE email_lower = ?');
  const byOidc = ctx.db.prepare('SELECT * FROM admin_users WHERE oidc_issuer = ? AND oidc_sub = ?');
  const insert = ctx.db.prepare(`INSERT INTO admin_users
    (admin_id, username, username_lower, display_name, email, email_lower, oidc_issuer, oidc_sub,
     password_hash, role, status, must_change_password, password_updated_at, created_at, updated_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`);
  const setPassword = ctx.db.prepare(`UPDATE admin_users SET password_hash = ?, password_updated_at = ?,
    must_change_password = ?, updated_at = ? WHERE admin_id = ?`);
  const setProfile = ctx.db.prepare(`UPDATE admin_users
    SET display_name = ?, email = ?, email_lower = ?, role = ?, status = ?,
        oidc_issuer = ?, oidc_sub = ?, updated_at = ?
    WHERE admin_id = ?`);
  const markLogin = ctx.db.prepare('UPDATE admin_users SET last_login_at = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE admin_id = ?');
  const markFailure = ctx.db.prepare('UPDATE admin_users SET failed_attempts = failed_attempts + 1, updated_at = ? WHERE admin_id = ?');
  const remove = ctx.db.prepare('DELETE FROM admin_users WHERE admin_id = ?');
  const countActiveSupers = ctx.db.prepare("SELECT count(*) AS total FROM admin_users WHERE role = 'super' AND status = 'active'");

  function ensureEmailUnique(email, excludeAdminId = null) {
    if (!email) return;
    const existing = byEmailLower.get(lower(email));
    if (existing && existing.admin_id !== excludeAdminId) {
      throw Object.assign(new Error('Email is already assigned to another administrator'), {
        status: 409, error: 'conflict'
      });
    }
  }

  function pickUniqueUsername({ email, preferredUsername, sub }) {
    const candidates = [];
    if (email && USERNAME.test(email)) candidates.push(email);
    if (preferredUsername && USERNAME.test(preferredUsername)) candidates.push(preferredUsername);
    const cleaned = String(preferredUsername || email?.split('@')[0] || sub || 'sso')
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'user';
    candidates.push(`sso_${cleaned}`);
    for (const candidate of candidates) {
      if (USERNAME.test(candidate) && !byLower.get(lower(candidate))) return candidate;
    }
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const suffix = randomBytes(4).toString('hex');
      const candidate = `sso_${cleaned.slice(0, 48)}_${suffix}`;
      if (!byLower.get(lower(candidate))) return candidate;
    }
    return `sso_${randomUUID().slice(0, 16)}`;
  }

  return {
    ROLES,
    STATUSES,
    count: () => ctx.db.prepare('SELECT count(*) AS total FROM admin_users').get().total,
    countActiveSupers: () => countActiveSupers.get().total,
    hasActiveSuper: () => countActiveSupers.get().total > 0,
    findById: adminId => byId.get(adminId) ?? null,
    findByUsername: username => byLower.get(lower(username)) ?? null,
    findByEmail: email => (email ? (byEmailLower.get(lower(email)) ?? null) : null),
    findByOidcSubject: (issuer, sub) => (issuer && sub ? (byOidc.get(issuer, sub) ?? null) : null),
    list({ status = null, role = null, limit = 50, offset = 0 } = {}) {
      const clauses = [];
      const args = [];
      if (status !== null) { clauses.push('status = ?'); args.push(status); }
      if (role !== null) { clauses.push('role = ?'); args.push(role); }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const { total } = ctx.db.prepare(`SELECT count(*) AS total FROM admin_users ${where}`).get(...args);
      const items = ctx.db.prepare(`SELECT * FROM admin_users ${where} ORDER BY created_at, admin_id LIMIT ? OFFSET ?`)
        .all(...args, limit, offset).map(publicUser);
      return { items, total, limit, offset };
    },
    /** Synchronous because `ctx.transaction` and the setup flow are synchronous. */
    create({ username, password, displayName = null, email = null, role = 'admin', createdBy = null,
      mustChangePassword = false, oidcIssuer = null, oidcSub = null }) {
      assertUsername(username);
      assertPassword(password);
      if (!ROLES.includes(role)) {
        throw Object.assign(new Error('role is not a supported value'), { status: 400, error: 'invalid_request' });
      }
      if (byLower.get(lower(username))) {
        throw Object.assign(new Error('Username already exists'), { status: 409, error: 'conflict' });
      }
      if (displayName !== null && (typeof displayName !== 'string' || displayName.length === 0 || displayName.length > 128)) {
        throw Object.assign(new Error('displayName must be 1..128 characters'), { status: 400, error: 'invalid_request' });
      }
      const cleanEmail = normalizeEmail(email);
      ensureEmailUnique(cleanEmail);
      const adminId = randomUUID();
      const now = ctx.now();
      insert.run(adminId, username, lower(username), displayName, cleanEmail, cleanEmail ? lower(cleanEmail) : null,
        oidcIssuer, oidcSub, hashPassword(password), role, Number(mustChangePassword), now, now, now, createdBy);
      return byId.get(adminId);
    },
    verify(username, password) {
      const row = byLower.get(lower(username));
      if (!row) {
        // Equalize timing against a real scrypt verification for unknown users.
        verifyPassword(password, DUMMY_HASH);
        return null;
      }
      if (row.status !== 'active') return { row, matched: false, disabled: true };
      return { row, matched: verifyPassword(password, row.password_hash), disabled: false };
    },
    updateProfile(adminId, { displayName, email, role, status, unbindOidc = false }) {
      const row = byId.get(adminId);
      if (!row) throw Object.assign(new Error('Admin not found'), { status: 404, error: 'not_found' });
      if (displayName !== undefined && displayName !== null &&
          (typeof displayName !== 'string' || displayName.length === 0 || displayName.length > 128)) {
        throw Object.assign(new Error('displayName must be 1..128 characters'), { status: 400, error: 'invalid_request' });
      }
      const nextEmail = email === undefined ? row.email : normalizeEmail(email);
      ensureEmailUnique(nextEmail, adminId);
      if (role !== undefined && !ROLES.includes(role)) {
        throw Object.assign(new Error('role is not a supported value'), { status: 400, error: 'invalid_request' });
      }
      if (status !== undefined && !STATUSES.includes(status)) {
        throw Object.assign(new Error('status is not a supported value'), { status: 400, error: 'invalid_request' });
      }
      if (typeof unbindOidc !== 'boolean') {
        throw Object.assign(new Error('unbindOidc must be a boolean'), { status: 400, error: 'invalid_request' });
      }
      const nextIssuer = unbindOidc ? null : row.oidc_issuer;
      const nextSub = unbindOidc ? null : row.oidc_sub;
      setProfile.run(
        displayName === undefined ? row.display_name : displayName,
        nextEmail,
        nextEmail ? lower(nextEmail) : null,
        role ?? row.role,
        status ?? row.status,
        nextIssuer,
        nextSub,
        ctx.now(),
        adminId
      );
      return byId.get(adminId);
    },
    /** Binds an unbound local admin to an exact OIDC `(issuer, sub)` identity. */
    bindOidc(adminId, { issuer, sub, email = null, displayName = null }) {
      const row = byId.get(adminId);
      if (!row) throw Object.assign(new Error('Admin not found'), { status: 404, error: 'not_found' });
      if (row.oidc_issuer && row.oidc_sub && (row.oidc_issuer !== issuer || row.oidc_sub !== sub)) {
        throw Object.assign(new Error('Administrator is already bound to a different SSO subject'), {
          status: 409, error: 'conflict'
        });
      }
      const owner = byOidc.get(issuer, sub);
      if (owner && owner.admin_id !== adminId) {
        throw Object.assign(new Error('SSO subject is already bound to another administrator'), {
          status: 409, error: 'conflict'
        });
      }
      const nextEmail = row.email ?? (email && EMAIL.test(email) ? email : null);
      if (nextEmail && nextEmail !== row.email) {
        const emailOwner = byEmailLower.get(lower(nextEmail));
        if (emailOwner && emailOwner.admin_id !== adminId) {
          // Keep existing email untouched if another record owns it.
          setProfile.run(row.display_name ?? displayName ?? null, row.email, row.email_lower,
            row.role, row.status, issuer, sub, ctx.now(), adminId);
          return byId.get(adminId);
        }
      }
      const nextDisplayName = row.display_name ?? (displayName ? String(displayName).slice(0, 128) : null);
      setProfile.run(nextDisplayName, nextEmail, nextEmail ? lower(nextEmail) : null,
        row.role, row.status, issuer, sub, ctx.now(), adminId);
      return byId.get(adminId);
    },
    /** Just-in-time provisions a local admin account for an authorized SSO user. */
    provisionFromOidc({ issuer, sub, email = null, preferredUsername = null, displayName = null, role = 'admin' }) {
      const safeRole = ROLES.includes(role) ? role : 'admin';
      const username = pickUniqueUsername({ email, preferredUsername, sub });
      const randomPassword = randomBytes(48).toString('base64url');
      const cleanName = displayName ? String(displayName).trim().slice(0, 128) || null : null;
      const cleanEmail = email && EMAIL.test(email) && !byEmailLower.get(lower(email)) ? email : null;
      return this.create({
        username,
        password: randomPassword,
        displayName: cleanName,
        email: cleanEmail,
        role: safeRole,
        createdBy: 'oidc',
        mustChangePassword: false,
        oidcIssuer: issuer,
        oidcSub: sub
      });
    },
    setPassword(adminId, password, { mustChangePassword = false } = {}) {
      const row = byId.get(adminId);
      if (!row) throw Object.assign(new Error('Admin not found'), { status: 404, error: 'not_found' });
      assertPassword(password);
      const now = ctx.now();
      setPassword.run(hashPassword(password), now, Number(mustChangePassword), now, adminId);
      return byId.get(adminId);
    },
    recordLogin(adminId) {
      const now = ctx.now();
      markLogin.run(now, now, adminId);
    },
    recordFailure(adminId) {
      if (adminId) markFailure.run(ctx.now(), adminId);
    },
    remove(adminId) {
      return Number(remove.run(adminId).changes);
    }
  };
}

// A well-formed scrypt hash of a value nobody knows, used only for timing parity.
const DUMMY_HASH = `scrypt$32768$8$1$${Buffer.alloc(16, 7).toString('base64')}$${Buffer.alloc(64, 11).toString('base64')}`;

export { sha256Hex, generateToken };
