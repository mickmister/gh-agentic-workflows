// Explicit operator-supplied output path; no machine-specific checkout discovery.
import { build } from '../../workflow-tools/node_modules/esbuild/lib/main.js';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const outfile = process.argv[2];
if (!outfile) throw Error('Usage: node packages/workflow-runtime/test/pack-service-artifact.mjs OUTPUT.mjs (from repository root)');
const result = await build({ entryPoints: ['packages/workflow-runtime/test/service-artifact.ts'], outfile, bundle: true, platform: 'node', format: 'esm', metafile: true,
  banner: { js: 'import {createRequire as __cr} from "node:module"; const require = __cr(import.meta.url);' } });
const sha = bytes => createHash('sha256').update(bytes).digest('hex'), sources = {};
for (const path of Object.keys(result.metafile.inputs)) sources[path] = sha(await readFile(path));
await writeFile(outfile + '.provenance.json', JSON.stringify({ purpose: 'Private deterministic actual service conformance artifact; Node test only', sha256: sha(await readFile(outfile)), sources }, null, 2) + '\n');
