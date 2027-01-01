import { build } from 'esbuild';
import { auditDynamicImports, extensionAudit, assetLoaderAudit, runtimeLoaderAudit, h3LoaderAudit, wsLoaderAudit } from './closure-audit.ts';
import { builtinModules } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));

// Published devframe/rpc 1.4.0 has an unused Node cache hash in its validation
// chunk. Eliminate that unused import, then prove no external import survives.
const unusedNodeHash = { name: 'unused-devframe-node-hash', setup(builder) {
  builder.onResolve({ filter: /^node:crypto$/ }, () => ({ path: 'node:crypto', external: true, sideEffects: false }));
} };
const manifest = [];
for (const entry of ['pi', 'mcp', 'remote-stdio']) {
  const nodeHost = entry !== 'pi';
  const result = await build({ entryPoints: [`src/${entry}.ts`], outfile: `dist/${entry}.mjs`, bundle: true, minify: nodeHost,
    platform: nodeHost ? 'node' : 'browser', conditions: nodeHost ? ['node'] : ['browser', 'workerd'], format: 'esm', target: nodeHost ? 'node22' : 'es2022',
    metafile: true, plugins: nodeHost ? [] : [unusedNodeHash] });
  for (const [path, output] of Object.entries(result.metafile.outputs)) {
    const external = output.imports.filter(value => value.external).map(value => value.path);
    if (external.some(name => !nodeHost || !builtins.has(name))) throw new Error(`Undeclared runtime import in ${path}: ${external.join(', ')}`);
    const text = readFileSync(path, 'utf8');
    if (nodeHost && (['srvx/node', 'bufferutil', 'utf-8-validate', 'WS_NO_BUFFER_UTIL'].some(site => text.includes(site)) || /createRequire\([^)]*\)\("srvx/.test(text))) throw Error('Unsupported legacy h3 runtime loader survived');
    const inputs = Object.keys(result.metafile.inputs).map(input => {
      const source = readFileSync(input, 'utf8');
      if (nodeHost) auditDynamicImports(input, source);
      return { path: input, sha256: createHash('sha256').update(source).digest('hex') };
    });
    const product = { path, bytes: output.bytes, target: nodeHost ? 'node22-only' : 'browser-workerd', externalImports: external,
      sha256: createHash('sha256').update(text).digest('hex'), inputs };
    manifest.push(product); console.log(JSON.stringify({ ...product, inputs: inputs.length }));
  }
}
mkdirSync('dist', { recursive: true });
const patch = '../../patches/@devframes__agentic@1.4.0.patch';
writeFileSync('dist/agentic.patch', readFileSync(patch));
writeFileSync('dist/build-manifest.json', JSON.stringify({ products: manifest, extensionAudit, assetLoaderAudit, runtimeLoaderAudit, h3LoaderAudit, wsLoaderAudit, adapter: { name: '@devframes/agentic', version: '1.4.0',
  patchSha256: createHash('sha256').update(readFileSync(patch)).digest('hex') } }, null, 2));
