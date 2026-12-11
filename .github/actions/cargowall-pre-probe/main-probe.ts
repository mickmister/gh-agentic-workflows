import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { daemonIdentity, request, save, verifyAndPublish } from './probe.ts';
import type { MainProof } from './evidence.ts';

export async function run(phase: 'main' | 'post'): Promise<void> {
  const daemon = daemonIdentity();
  if (phase === 'main') {
    if (process.env['INPUT_BEFORE-MAIN-ABSENT'] !== 'true' || process.env.INPUT_SUPPORTED !== 'true' ||
        process.env.INPUT_PID !== daemon.split(':')[0]) throw new Error('Regular startup/output mismatch');
    save('daemon', daemon);
    // The transport main ran before regular CargoWall startup, so relocate its
    // live log now. Keep the cleanup-tail path empty without truncating the FD.
    const directory = join(process.env.PRIVATE_OBSERVABILITY_DIR!, 'firewall');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    renameSync('/tmp/cargowall.log', join(directory, 'cargowall.log'));
    writeFileSync('/tmp/cargowall.log', '', { mode: 0o600 });
    save('main', await request('main'));
  } else {
    if (daemon !== JSON.parse(process.env.STATE_daemon!)) throw new Error('Regular daemon changed');
    const proof: MainProof = {
      startup: 'main', beforeMainAbsent: true, supported: true,
      outputPid: Number(process.env.INPUT_PID), daemon,
      main: JSON.parse(process.env.STATE_main!), post: await request('post'),
    };
    await verifyAndPublish(proof);
  }
  console.log(`CargoWall ${phase} probe: regular action ready, same live daemon, HTTPS success.`);
}
