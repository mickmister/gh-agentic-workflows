import { chmod, copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'src/local-runner');
const destination = join(root, 'dist/alohak');
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
// Only the local runner's runtime closure; no agent SDKs, model providers, tsx or pg driver.
// TypeScript is a runtime dependency of the syntax-only source manifest reader.
const dependencies = Object.fromEntries([
  '@clack/prompts', '@electric-sql/pglite', '@opentelemetry/api',
  '@tanstack/workflow-core', '@tanstack/workflow-runtime',
  '@tanstack/workflow-store-drizzle-postgres', 'drizzle-orm', 'typescript', 'zod',
].map(name => [name, manifest.dependencies[name]]));

const program = ts.createProgram([join(source, 'cli.ts')], {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  skipLibCheck: true,
  noEmitOnError: true,
  rootDir: source,
  outDir: join(destination, 'lib'),
  types: ['node'],
});
const diagnostics = ts.getPreEmitDiagnostics(program);

if (diagnostics.length) {
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: file => file,
    getCurrentDirectory: () => root,
    getNewLine: () => '\n',
  }));
  process.exitCode = 1;
} else {
  await rm(destination, { recursive: true, force: true });
  const result = program.emit();

  if (result.emitSkipped) throw Error('CLI compilation emitted no output');

  // Keep original syntax and line numbers beside the compiled manifest reader.
  // These are data for the compiler API, never executed as TypeScript.
  for (const name of ['workflows.ts', 'forms.ts', 'catalog.ts']) {
    await copyFile(join(source, name), join(destination, 'lib', name));
  }

  await writeFile(join(destination, 'package.json'), `${JSON.stringify({
    name: 'alohak',
    version: '0.1.0-prealpha.1',
    description: 'Local native workflow runner with terminal reviews and source-aware progress',
    type: 'module',
    engines: { node: '>=22.19.0' },
    bin: { alohak: 'lib/cli.js' },
    files: ['lib/', 'README.md'],
    dependencies,
    // npm overrides apply only at the root, so these immutable URLs are direct
    // dependencies too. They satisfy the native packages' exact version edges.
    overrides: Object.fromEntries(Object.entries(dependencies).filter(([name]) => name.startsWith('@tanstack/workflow-'))),
  }, null, 2)}\n`);
  await copyFile(join(root, 'scripts/cli-README.md'), join(destination, 'README.md'));
  await chmod(join(destination, 'lib/cli.js'), 0o755);
  console.log(`Built ${destination}`);
}
