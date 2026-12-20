// Provider registry: maps a catalog id to its adapter module.
// Every adapter exports `id` and `createProvider(config, deps) -> { id, check(input) }`.

import * as aliyun from './aliyun.js';
import * as tencent from './tencent.js';
import * as yidun from './yidun.js';
import { providerDefinition } from './catalog.js';
import { ProviderError } from './http.js';

export const ADAPTERS = Object.freeze({ aliyun, tencent, yidun });

/**
 * @param {string} id  catalog id
 * @param {object} config  stored field values, secrets included
 * @param {{ fetch?: Function, now?: () => Date, nonce?: () => string, timeoutMs?: number }} [deps]
 */
export function createProvider(id, config, deps = {}) {
  if (!providerDefinition(id) || !Object.hasOwn(ADAPTERS, id)) throw new ProviderError('config', 'Unknown image provider');
  return ADAPTERS[id].createProvider(config, deps);
}
