// Placeholder. The aliyun worker replaces this file with the real adapter.
// Contract: see .trellis/tasks/image-moderation/PLAN.md section 3.

import { ProviderError } from './http.js';

export const id = 'aliyun';

export function createProvider(_config, _deps = {}) {
  return {
    id,
    async check() {
      throw new ProviderError('config', 'Image provider adapter is not implemented');
    }
  };
}
