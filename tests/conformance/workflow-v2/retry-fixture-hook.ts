// Only substitute the paid-inference executable at the existing launcher spawn.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const spawn = childProcess.spawn;

childProcess.spawn = function(bin: any, args: any, options: any) {
  if (args?.[0]?.endsWith('/pi-coding-agent/dist/bundle/cli.js')) return spawn(process.execPath, ['--experimental-strip-types', fileURLToPath(new URL('./retry-fixture-child.ts', import.meta.url))], options);

  return spawn(bin, args, options);
} as typeof childProcess.spawn;
syncBuiltinESMExports();
