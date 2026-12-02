import { build } from 'esbuild';

// Published devframe/rpc 1.4.0 has an unused Node cache hash in its validation
// chunk. Eliminate that unused import, then prove no external import survives.
const unusedNodeHash = { name: 'unused-devframe-node-hash', setup(builder) {
  builder.onResolve({ filter: /^node:crypto$/ }, () => ({ path: 'node:crypto', external: true, sideEffects: false }));
} };
for (const entry of ['pi', 'mcp']) {
  const result = await build({ entryPoints: [`src/${entry}.ts`], outfile: `dist/${entry}.mjs`, bundle: true,
    platform: 'browser', conditions: ['browser', 'workerd'], format: 'esm', target: 'es2022',
    metafile: true, plugins: [unusedNodeHash] });
  for (const [path, output] of Object.entries(result.metafile.outputs)) {
    if (output.imports.some(value => value.external)) throw new Error(`Unresolved runtime import in ${path}`);
    console.log(JSON.stringify({ path, bytes: output.bytes, externalImports: 0 }));
  }
}
