import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: ['tests/native-host/*.test.ts'], testTimeout: 20000 } });
