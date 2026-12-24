import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOwned, passed, cleanupProducers, requireQuiescence, terminate, liveMembers } from './processes.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// A child starts a grandchild writer in the inherited owned group. Fixed-size writes
// keep scratch tiny even when a regression leaves a producer running briefly.
for (const mode of ['timeout', 'failure', 'success']) test(`owned grandchild writer: ${mode}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'adoption-process-'));
  let owner: any;

  try {
    const target = join(root, 'writer'), ready = join(root, 'ready');
    const writer = `const fs=require('fs'); process.on('SIGTERM',()=>{}); fs.writeFileSync(${JSON.stringify(ready)},'ready'); let n=0; setInterval(()=>fs.writeFileSync(${JSON.stringify(target)},String(++n)),10);`;
    const command = `const {spawn}=require('child_process'),fs=require('fs'); spawn(process.execPath,['-e',${JSON.stringify(writer)}],{stdio:'ignore'}); const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(target)})){clearInterval(t); ${mode === 'timeout' ? 'setInterval(()=>{},1000);' : `process.exit(${mode === 'failure' ? 7 : 0});`}}},10);`;
    const facts = await runOwned(root, 'fixture', process.execPath, ['-e', command], { timeoutMs: mode === 'timeout' ? 400 : 3000 });

    owner = facts.owner;
    assert(existsSync(ready)); assert(existsSync(target));
    assert.equal(facts.timedOut, mode === 'timeout');
    assert.equal(facts.status, mode === 'timeout' ? null : mode === 'failure' ? 7 : 0);
    assert.equal(facts.signal, mode === 'timeout' ? 'SIGTERM' : null);
    assert.equal(facts.cleanup, true); assert.equal(passed(facts), mode === 'success');
    assert.deepEqual(liveMembers(owner), []);
    const after = readFileSync(target, 'utf8');

    await sleep(80); assert.equal(readFileSync(target, 'utf8'), after);
    assert(await cleanupProducers(root)); requireQuiescence(root);
  } finally { if (owner) await terminate(owner);

    rmSync(root, { recursive: true }); }
});
test('launch failure has truthful facts and no writer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'adoption-launch-'));

  try {
    const f = await runOwned(root, 'missing', '/no-such-owned-command', [], { timeoutMs: 100 });

    assert(f.launchFailed); assert.equal(f.status, null); assert.equal(f.timedOut, false); assert(f.cleanup); assert(!passed(f));
    assert(await cleanupProducers(root)); requireQuiescence(root);
  } finally { rmSync(root, { recursive: true }); }
});
test('unknown admission and failed cleanup refuse sealing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'adoption-unknown-'));

  try {
    mkdirSync(join(root, 'producers'));
    writeFileSync(join(root, 'producers/unknown.json'), JSON.stringify({ cleanup: false }));
    assert.throws(() => requireQuiescence(root));
    assert.equal(await cleanupProducers(root), false);
    assert.throws(() => requireQuiescence(root));
    // Model an unkillable live group without creating a real unkillable process.
    const owner = { pgid: 999999, start: '1', boot: 'test' };

    assert.equal(await terminate(owner, 0, 0, () => [999999], () => true), false);
    assert.equal(await terminate(owner, 0, 0, () => { throw Error('unknown'); }), false);
  } finally { rmSync(root, { recursive: true }); }
});

test('supervisor SIGTERM cleans an owned writer and records interruption', async () => {
  const root = mkdtempSync(join(tmpdir(), 'adoption-signal-'));
  let owner: any;

  try {
    const target = join(root, 'writer');
    const module = new URL('./processes.ts', import.meta.url).href;
    const writer = `const fs=require('fs'); let n=0; setInterval(()=>fs.writeFileSync(${JSON.stringify(target)},String(++n)),10);`;
    const script = `import {runOwned} from ${JSON.stringify(module)}; import {existsSync} from 'node:fs'; const timer=setInterval(()=>{if(existsSync(${JSON.stringify(target)})){clearInterval(timer);process.kill(process.pid,'SIGTERM');}},10); const f=await runOwned(${JSON.stringify(root)},'signal',process.execPath,['-e',${JSON.stringify(writer)}],{timeoutMs:2000}); if(!f.interrupted||!f.cleanup)process.exitCode=1;`;
    // Outer owner also bounds the fixture if SIGTERM handling regresses.
    const outer = join(root, 'outer');

    mkdirSync(outer);
    const f = await runOwned(outer, 'supervisor', process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script], { timeoutMs: 3500 });

    owner = f.owner; assert(passed(f));
    const inner = JSON.parse(readFileSync(join(root, 'producers/signal.json'), 'utf8'));

    assert(inner.interrupted); assert(inner.cleanup); assert(!inner.timedOut);
    assert.deepEqual(liveMembers(inner.owner), []);
    const after = readFileSync(target, 'utf8');

    await sleep(60); assert.equal(readFileSync(target, 'utf8'), after);
  } finally { if(owner) await terminate(owner);

    rmSync(root, { recursive: true }); }
});
