// Inference-free fixture injection at the Pi executable boundary only. The real
// pi-launch.ts still configures retry/model policy and launches/forwards signals.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const original = childProcess.spawn;

childProcess.spawn = function(bin: any, args: any, options: any) {
  if (args?.[0]?.endsWith('/pi-coding-agent/dist/bundle/cli.js')) {
    return original(process.execPath, ['--experimental-strip-types', fileURLToPath(new URL('./lifecycle-child.ts', import.meta.url)), process.env.PROOF_LIFE_ROOT!, process.env.PROOF_LIFE_MODE!], options);
  }

  return original(bin, args, options);
} as typeof childProcess.spawn;
syncBuiltinESMExports();
