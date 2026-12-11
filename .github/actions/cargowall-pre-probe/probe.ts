import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { get } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { assertEvidence, hosts } from './evidence.ts';
import type { MainProof, Phase, Probe, Proof } from './evidence.ts';

export function daemonIdentity(): string {
  const pid = readFileSync('/tmp/cargowall.pid', 'utf8').trim();
  if (!/^[1-9]\d*$/.test(pid)) throw new Error('Missing CargoWall PID');
  execFileSync('sudo', ['-n', 'kill', '-0', pid], { stdio: 'ignore' });
  if (!readFileSync(`/proc/${pid}/comm`, 'utf8').trim().startsWith('cargowall')) {
    throw new Error('Unexpected daemon process');
  }
  if (statSync('/tmp/cargowall-ready').mtimeMs + 1000 < statSync('/tmp/cargowall.pid').mtimeMs) {
    throw new Error('Stale readiness sentinel');
  }
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const startTicks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  return `${pid}:${startTicks}`;
}

export function save(name: string, value: unknown): void {
  appendFileSync(process.env.GITHUB_STATE!, `${name}=${JSON.stringify(value)}\n`);
}

export async function request(phase: Phase): Promise<Probe> {
  const host = hosts[phase];
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const req = get(`https://${host}/`, { family: 4, agent: false }, (response) => {
      const address = response.socket.remoteAddress;
      response.resume();
      response.on('error', reject);
      response.on('end', () => {
        if (response.statusCode !== 200 || !address) reject(new Error('Fixed HTTPS request failed'));
        else resolve({ host, pid: process.pid, started, ended: Date.now(), address });
      });
    });
    // Wall-clock bound includes DNS, connect, TLS and body; socket inactivity
    // timeouts alone do not bound all of these phases.
    const timer = setTimeout(() => req.destroy(new Error('Fixed HTTPS request timed out')), 20000);
    req.on('error', reject);
    req.on('close', () => clearTimeout(timer));
  });
}

export async function run(phase: Phase): Promise<void> {
  const daemon = daemonIdentity();
  if (phase === 'pre') save('daemon', daemon);
  else if (daemon !== JSON.parse(process.env.STATE_daemon!)) throw new Error('CargoWall daemon changed');
  const probe = await request(phase);
  if (phase !== 'post') save(phase, probe);
  else {
    const proof: Proof = {
      daemon, pre: JSON.parse(process.env.STATE_pre!), main: JSON.parse(process.env.STATE_main!), post: probe,
    };
    await verifyAndPublish(proof);
  }
  console.log(`CargoWall ${phase} probe: ready, same live daemon, HTTPS success.`);
}

export async function verifyAndPublish(proof: Proof | MainProof): Promise<void> {
  const deadline = Date.now() + 15000;
  while (true) {
    try { assertEvidence(readFileSync('/tmp/cargowall-audit.json', 'utf8'), proof); break; }
    catch (error) { if (Date.now() >= deadline) throw error; await delay(250); }
  }
  // Only fixed public destinations, hook PIDs/time windows and daemon identity.
  // The private audit/daemon payload is never printed.
  console.log(`CargoWall lifecycle proof: ${JSON.stringify(proof)}`);
}
