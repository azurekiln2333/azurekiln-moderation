import { DEFAULT_KEY_GRACE_MS, KEY_GRACE_MAX_MS, KEY_GRACE_MIN_MS } from './crypto.js';

export const DEFAULT_SESSION_TTL_MS = 43_200_000;
export const DEFAULT_SESSION_IDLE_MS = 1_800_000;
export const SESSION_TTL_MIN_MS = 900_000;
export const SESSION_TTL_MAX_MS = 2_592_000_000;
export const SESSION_IDLE_MIN_MS = 300_000;
export const SESSION_IDLE_MAX_MS = 604_800_000;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function invalid(ctx, message) {
  return ctx.httpError(400, 'invalid_request', message);
}

/**
 * Validates an optional public origin used for Origin checks and OIDC callbacks.
 * Non-loopback origins must use HTTPS and never carry credentials, paths, query, or hash.
 */
export function normalizePublicOrigin(ctx, value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw invalid(ctx, 'publicOrigin must be a string or null');
  const trimmed = value.trim();
  if (trimmed === '') return null;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw invalid(ctx, 'publicOrigin must be an absolute HTTP(S) origin');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw invalid(ctx, 'publicOrigin must be an HTTP(S) origin without credentials, query, or fragment');
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw invalid(ctx, 'publicOrigin must not contain a path');
  }
  if (url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname)) {
    throw invalid(ctx, 'publicOrigin must use HTTPS unless it points at loopback');
  }
  return url.origin;
}

function validateIntegerRange(ctx, value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw invalid(ctx, `${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

/**
 * Database-backed runtime settings for the admin console (`system_settings`).
 *
 * Deployment variables (`HOST`, `PORT`, `MODERATION_DB_PATH`) remain in the
 * process environment; runtime behavior such as public origin, key rotation
 * grace window, and session lifetimes lives in SQLite and is managed through
 * `/admin`. Programmatic `options` passed to `createApp` still serve as
 * fallbacks for embedded callers and tests when no DB row has been saved yet.
 */
export function initializeSettings(ctx, options = {}) {
  const selectAll = ctx.db.prepare('SELECT key, value, updated_at FROM system_settings');
  const upsert = ctx.db.prepare(`INSERT INTO system_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  const remove = ctx.db.prepare('DELETE FROM system_settings WHERE key = ?');

  const fallback = {
    publicOrigin: options.publicOrigin ?? ctx.publicOrigin ?? null,
    keyGraceMs: options.keyGraceMs ?? ctx.keyGraceMs ?? DEFAULT_KEY_GRACE_MS,
    sessionTtlMs: options.sessionTtlMs ?? ctx.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS,
    sessionIdleMs: options.sessionIdleMs ?? ctx.sessionIdleMs ?? DEFAULT_SESSION_IDLE_MS
  };

  function readMap() {
    const map = new Map();
    let latestUpdatedAt = null;
    for (const row of selectAll.all()) {
      map.set(row.key, row.value);
      if (!latestUpdatedAt || row.updated_at > latestUpdatedAt) latestUpdatedAt = row.updated_at;
    }
    return { map, updatedAt: latestUpdatedAt };
  }

  function parseNumber(raw, defaultValue, min, max) {
    if (raw === undefined) return defaultValue;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : defaultValue;
  }

  function current() {
    const { map, updatedAt } = readMap();
    const publicOrigin = map.has('public_origin') ? (map.get('public_origin') || null) : fallback.publicOrigin;
    const keyGraceMs = parseNumber(map.get('key_grace_ms'), fallback.keyGraceMs, KEY_GRACE_MIN_MS, KEY_GRACE_MAX_MS);
    const sessionTtlMs = parseNumber(map.get('session_ttl_ms'), fallback.sessionTtlMs, SESSION_TTL_MIN_MS, SESSION_TTL_MAX_MS);
    const sessionIdleMs = parseNumber(map.get('session_idle_ms'), fallback.sessionIdleMs, SESSION_IDLE_MIN_MS, SESSION_IDLE_MAX_MS);
    return { publicOrigin, keyGraceMs, sessionTtlMs, sessionIdleMs, updatedAt };
  }

  function publicView() {
    return {
      ...current(),
      defaults: {
        keyGraceMs: DEFAULT_KEY_GRACE_MS,
        sessionTtlMs: DEFAULT_SESSION_TTL_MS,
        sessionIdleMs: DEFAULT_SESSION_IDLE_MS
      },
      limits: {
        keyGraceMs: { min: KEY_GRACE_MIN_MS, max: KEY_GRACE_MAX_MS },
        sessionTtlMs: { min: SESSION_TTL_MIN_MS, max: SESSION_TTL_MAX_MS },
        sessionIdleMs: { min: SESSION_IDLE_MIN_MS, max: SESSION_IDLE_MAX_MS }
      }
    };
  }

  function save(patch = {}) {
    const prev = current();
    const nextPublicOrigin = Object.hasOwn(patch, 'publicOrigin')
      ? normalizePublicOrigin(ctx, patch.publicOrigin)
      : prev.publicOrigin;
    const nextKeyGraceMs = Object.hasOwn(patch, 'keyGraceMs')
      ? (patch.keyGraceMs === null
        ? DEFAULT_KEY_GRACE_MS
        : validateIntegerRange(ctx, patch.keyGraceMs, 'keyGraceMs', KEY_GRACE_MIN_MS, KEY_GRACE_MAX_MS))
      : prev.keyGraceMs;
    const nextSessionTtlMs = Object.hasOwn(patch, 'sessionTtlMs')
      ? (patch.sessionTtlMs === null
        ? DEFAULT_SESSION_TTL_MS
        : validateIntegerRange(ctx, patch.sessionTtlMs, 'sessionTtlMs', SESSION_TTL_MIN_MS, SESSION_TTL_MAX_MS))
      : prev.sessionTtlMs;
    const nextSessionIdleMs = Object.hasOwn(patch, 'sessionIdleMs')
      ? (patch.sessionIdleMs === null
        ? DEFAULT_SESSION_IDLE_MS
        : validateIntegerRange(ctx, patch.sessionIdleMs, 'sessionIdleMs', SESSION_IDLE_MIN_MS, SESSION_IDLE_MAX_MS))
      : prev.sessionIdleMs;

    if (nextSessionIdleMs > nextSessionTtlMs) {
      throw invalid(ctx, 'sessionIdleMs must not exceed sessionTtlMs');
    }

    const now = ctx.now();
    ctx.transaction(() => {
      if (Object.hasOwn(patch, 'publicOrigin')) {
        if (nextPublicOrigin === null) remove.run('public_origin');
        else upsert.run('public_origin', nextPublicOrigin, now);
      }
      if (Object.hasOwn(patch, 'keyGraceMs')) {
        upsert.run('key_grace_ms', String(nextKeyGraceMs), now);
      }
      if (Object.hasOwn(patch, 'sessionTtlMs')) {
        upsert.run('session_ttl_ms', String(nextSessionTtlMs), now);
      }
      if (Object.hasOwn(patch, 'sessionIdleMs')) {
        upsert.run('session_idle_ms', String(nextSessionIdleMs), now);
      }
    });
    return publicView();
  }

  return {
    get: current,
    publicView,
    save
  };
}
