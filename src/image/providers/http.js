// Shared outbound HTTP for image providers.
// Rules: HTTPS only, no redirects, a hard timeout, a response size cap, JSON only,
// and error messages that never contain request bodies, headers, or credentials.

import { DEFAULT_TIMEOUT_MS } from './catalog.js';

export const MAX_RESPONSE_BYTES = 1_048_576;

/**
 * Error raised by every provider adapter. Core treats any throw as a provider failure
 * and queues the image for manual review, so `code` exists only for audits and the test button.
 * code: 'config' | 'timeout' | 'network' | 'http' | 'invalid_response' | 'provider'
 */
export class ProviderError extends Error {
  constructor(code, message, { status = null, providerCode = null } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.status = status;
    this.providerCode = providerCode === null || providerCode === undefined ? null : String(providerCode).slice(0, 64);
  }
}

/**
 * Sends one request and returns `{ status, json }`.
 * `fetch` is injectable so tests never reach the network.
 */
export async function sendRequest({ fetch = globalThis.fetch, url, method = 'POST', headers = {}, body,
  timeoutMs = DEFAULT_TIMEOUT_MS }) {
  let target;
  try { target = new URL(url); } catch { throw new ProviderError('config', 'Provider URL is invalid'); }
  if (target.protocol !== 'https:') throw new ProviderError('config', 'Provider URL must use HTTPS');

  let response;
  try {
    response = await fetch(target.href, {
      method, headers, body, redirect: 'error', signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new ProviderError('timeout', 'Provider request timed out');
    }
    throw new ProviderError('network', 'Provider request failed');
  }

  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new ProviderError('invalid_response', 'Provider response is too large', { status: response.status });
  }
  let text;
  try { text = await response.text(); } catch {
    throw new ProviderError('network', 'Provider response could not be read', { status: response.status });
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new ProviderError('invalid_response', 'Provider response is too large', { status: response.status });
  }
  let json = null;
  try { json = text === '' ? null : JSON.parse(text); } catch { json = null; }
  if (!response.ok) {
    throw new ProviderError('http', `Provider returned HTTP ${response.status}`, { status: response.status });
  }
  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    throw new ProviderError('invalid_response', 'Provider response is not a JSON object', { status: response.status });
  }
  return { status: response.status, json };
}

/** RFC 3986 percent-encoding (encodeURIComponent plus ! ' ( ) *). */
export function rfc3986(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** application/x-www-form-urlencoded body with RFC 3986 encoding, keys in insertion order. */
export function formBody(params) {
  return Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${rfc3986(key)}=${rfc3986(value)}`)
    .join('&');
}
