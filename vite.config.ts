import { defineConfig } from 'vite-plus';

export default defineConfig({
  // Introduce linting without a repository-wide formatting rewrite.
  check: { fmt: false },
  lint: {
    ignorePatterns: ['**/node_modules/**', '**/dist/**'],
    rules: {
      'no-debugger': 'error', 'no-unreachable': 'error',
      // Signal dispatch uses side-effecting conditional expressions.
      'no-unused-expressions': ['warn', { allowTernary: true }],
    },
    overrides: [{
      files: ['**/*.test.ts'],
      // node:test owns execution and reports async test failures itself.
      rules: { 'typescript/no-floating-promises': ['warn', { allowForKnownSafeCalls: [{ from: 'package', name: 'test', package: 'node' }] }] },
    }],
  },
});
