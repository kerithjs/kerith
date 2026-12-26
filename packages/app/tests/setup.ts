import { afterEach } from 'vitest';
import { resetGlobalState } from '@kerith/core/internal';

afterEach(() => {
  resetGlobalState();
});
