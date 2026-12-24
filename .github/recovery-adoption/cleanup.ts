import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { cleanupProducers } from './processes.ts';

const root = join(process.env.RUNNER_TEMP!, 'recovery-private');

mkdirSync(join(root, 'producers'), { recursive: true, mode: 0o700 });

try { if (!await cleanupProducers(root)) throw Error(); }
catch { console.error('Owned producer quiescence unknown or failed; sealing blocked.'); process.exitCode = 1; }
