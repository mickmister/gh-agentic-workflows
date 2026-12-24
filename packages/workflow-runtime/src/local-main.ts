import { readFile } from 'node:fs/promises';
import { localProfile } from './local-profile.ts';
import { createLocalHost } from './local-host.ts';
import { localShutdownExitCode } from './local-shutdown.ts';
import { serveLocalHttp } from './local-http.ts';

// No default CWD authority and no automatic task launch.
const file = process.argv[2];

if (!file?.startsWith('/')) throw Error('Absolute trusted local profile path required');

const profile = localProfile.parse(JSON.parse(await readFile(file, 'utf8')));
const host = await createLocalHost(profile, process.env);
const server = await serveLocalHttp(host, profile.service.port);
let closing = false;

async function close() {
  if (closing) return;

  closing = true;
  // Stop socket admissions immediately, in parallel with owned business drain.
  const sockets = server.close();
  const report = await host.close();
  const network = await sockets;

  if (localShutdownExitCode(report, network)) {
    console.error('Unresolved local shutdown', JSON.stringify(report)); process.exitCode = 1;
  }
}

process.once('SIGTERM', () => { void close(); });
process.once('SIGINT', () => { void close(); });
