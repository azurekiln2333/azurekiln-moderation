// Builds the result shape that src/image/index.js accepts from a provider:
// { decision: 'pass'|'block'|'review', categories: string[], hits: [{ category, type, ruleId }] }.
// Provider labels go into `hits[].ruleId` (max 128 chars). Text, OCR content, URLs, and scores never do.

import { IMAGE_CATEGORIES } from './catalog.js';
import { ProviderError } from './http.js';

const DECISIONS = new Set(['pass', 'block', 'review']);
const MAX_ITEMS = 50;

/**
 * @param {object} input
 * @param {'pass'|'block'|'review'} input.decision
 * @param {Array<{ category: string, label?: string }>} [input.labels]  mapped category + raw provider label
 * @param {string} input.provider  provider id, stored as hits[].type
 */
export function buildResult({ decision, labels = [], provider }) {
  if (!DECISIONS.has(decision)) throw new ProviderError('invalid_response', 'Provider decision is not recognised');
  const categories = [];
  const hits = [];
  const seen = new Set();
  for (const entry of labels) {
    if (!entry || typeof entry !== 'object') continue;
    const category = IMAGE_CATEGORIES.includes(entry.category) ? entry.category : 'other';
    if (!categories.includes(category) && categories.length < MAX_ITEMS) categories.push(category);
    const ruleId = typeof entry.label === 'string' && entry.label.length > 0 ? entry.label.slice(0, 128) : undefined;
    const key = `${category}\u0000${ruleId ?? ''}`;
    if (seen.has(key) || hits.length >= MAX_ITEMS) continue;
    seen.add(key);
    hits.push({ category, type: String(provider).slice(0, 128), ...(ruleId ? { ruleId } : {}) });
  }
  return { decision, categories, hits };
}
