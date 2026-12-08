import { defineConfig } from 'vite-plus';

export default defineConfig({
  // Introduce linting without a repository-wide formatting rewrite.
  check: { fmt: false },
  lint: {
    ignorePatterns: ['**/node_modules/**', '**/dist/**'],
    rules: { 'no-debugger': 'error', 'no-unreachable': 'error' },
  },
});
