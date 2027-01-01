import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRecommendedConfig } from '../../src/index.js';

describe('createRecommendedConfig', () => {
  it('applies policy overrides from kerith.config and preserves invariant lint severity', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-eslint-config-'));
    fs.writeFileSync(
      path.join(cwd, 'kerith.config.js'),
      `export default { rules: { PRIVATE_IMPORT: 'warn', DEEP_IMPORT: 'off' } };`,
    );

    try {
      const config = await createRecommendedConfig({ cwd });
      expect(config.rules['kerith/no-private-imports']).toBe('warn');
      expect(config.rules['kerith/no-deep-imports']).toEqual(['off', { maxDepth: 3 }]);
      expect(config.rules['kerith/no-relative-boundary']).toBe('error');
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
