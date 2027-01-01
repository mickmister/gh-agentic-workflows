import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: ['tests/application-authority/*.test.ts'], testTimeout: 20000 } });
