import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

// NodeNext emits the complete source module closure; no bundler/consumer loader.
rmSync('dist/node', { recursive: true, force: true });
execFileSync('tsc', ['-p', 'tsconfig.build.json'], { stdio: 'inherit' });

// TS 5.9 rewrites executable imports but preserves authoring extensions in d.ts.
// Declarations must resolve the shipped JS modules, not absent authoring sources.
for (const file of readdirSync('dist/node').filter(name => name.endsWith('.d.ts'))) {
  const path = `dist/node/${file}`;

  writeFileSync(path, readFileSync(path, 'utf8').replace(/(['"])(\.\.?\/[^'"\n]+)\.ts\1/g, '$1$2.js$1'));
}
