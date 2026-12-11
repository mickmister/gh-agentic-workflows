export const hosts = { pre: 'example.com', main: 'example.org', post: 'example.net' } as const;
export type Phase = keyof typeof hosts;
export type Probe = { host: string; pid: number; started: number; ended: number; address: string };
export type Proof = { daemon: string; pre: Probe; main: Probe; post: Probe };
export type MainProof = Omit<Proof, 'pre'> & {
  startup: 'main'; beforeMain: 'absent'; supported: 'active'; outputPid: number;
};

export function assertEvidence(audit: string, proof: Proof | MainProof): void {
  if (!/^\d+:\d+$/.test(proof.daemon)) throw new Error('Invalid daemon identity');
  if ('startup' in proof && (proof.startup !== 'main' || proof.beforeMain !== 'absent' ||
      proof.supported !== 'active' || proof.outputPid !== Number(proof.daemon.split(':')[0]))) {
    throw new Error('Invalid regular-action startup/output proof');
  }
  // The live file may end in a partially written record. Never ignore a corrupt
  // complete record. The archived file must be complete (checked by verify.ts).
  const lines = audit.split('\n');
  lines.pop();
  const events = lines.filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { throw new Error('Invalid audit JSONL'); }
  });
  const probes: [Phase, Probe][] = 'startup' in proof
    ? [['main', proof.main], ['post', proof.post]]
    : [['pre', proof.pre], ['main', proof.main], ['post', proof.post]];
  for (const [phase, probe] of probes) {
    if (!probe || probe.host !== hosts[phase] || !Number.isSafeInteger(probe.pid) || probe.pid <= 0 ||
        !Number.isFinite(probe.started) || !Number.isFinite(probe.ended) ||
        probe.started > probe.ended || !probe.address) throw new Error(`Invalid ${phase} proof`);
    const found = events.some((event) => {
      const time = Date.parse(event.timestamp);
      return ['connection_allowed', 'connection_late_allowed', 'connection_blocked'].includes(event.event_type) &&
        event.blocked === false && event.pid === probe.pid && event.dst_port === 443 &&
        time >= probe.started - 1000 && time <= probe.ended + 1000 &&
        event.dst_ip === probe.address &&
        (!event.dst_hostname || event.dst_hostname === probe.host);
    });
    if (!found) throw new Error(`Missing ${phase} network evidence`);
  }
  if (probes.some(([, probe], index) => index > 0 && probes[index - 1][1].ended > probe.started)) {
    throw new Error('Invalid phase ordering');
  }
  if (new Set(probes.map(([, probe]) => probe.pid)).size !== probes.length) {
    throw new Error('Expected separate hook processes');
  }
}
