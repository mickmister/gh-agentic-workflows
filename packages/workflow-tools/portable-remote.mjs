/** Same narrow Devframe 1.4.0 unused-cache handling as the extension build.
 * No polyfill: reachable Node code MUST fail the final output audit. */
export const portableRemotePlugin = { name: 'portable-remote-devframe', setup(builder) {
  builder.onResolve({ filter: /^node:crypto$/ }, args => args.importer.includes('/devframe/dist/validation-')
    ? { path: 'node:crypto', external: true, sideEffects: false } : undefined);
} };
export function assertPortableRemote(result) {
  if (!result.metafile) throw Error('Remote browser build requires metafile');
  for (const [path, output] of Object.entries(result.metafile.outputs)) {
    if (output.imports.some(item => item.external)) throw Error(`Unresolved remote browser import in ${path}`);
  }
  if (Object.keys(result.metafile.inputs).some(path => /workflow-runtime|devframe\/dist\/(node|adapters)/.test(path)))
    throw Error('Node host leaked into remote browser entry');
}
