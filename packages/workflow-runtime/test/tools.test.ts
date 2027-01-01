import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";

test('client disconnect supplies host cancellation and drains admitted handler cleanup', async () => {
  let entered!: () => void; const started = new Promise<void>(ok => { entered = ok; });
  let canceled = false, cleaned = false;
  const bridge = await serveTools(`/tmp/${'disconnect-'.repeat(20)}/socket`, {
    async call(_call, signal) {
      entered();
      await new Promise<void>(ok => signal!.addEventListener('abort', () => { canceled = true; ok(); }, { once: true }));
      await new Promise(ok => setTimeout(ok, 25)); cleaned = true;

      return { completedReceipt: true }; // Late channel cancellation must not undo completed effects.
    },
  }, { names: ['fixture'] });

  try {
    const req = request({ socketPath: bridge.socket, path: '/tool', method: 'POST', headers: { authorization: `Bearer ${bridge.token}` } });

    req.on('error', () => {}); req.end(JSON.stringify({ name: 'fixture', callId: 'disconnect', args: { signal: 'forged' } }));
    await started; req.destroy(); await bridge.quiesce();
    assert(canceled); assert(cleaned);
  } finally { await bridge.close(); }
});
import { lstat } from "node:fs/promises";
import { serveTools } from "../src/tools.ts";

test("long private workspace paths use a short authenticated socket with owned cleanup", async () => {
  const bridge = await serveTools(`/tmp/${"private-workspace-".repeat(20)}/socket`, { call: async call => ({ echoed: call.args }) }, { names: ["fixture"] });

  try {
    assert(Buffer.byteLength(bridge.socket) <= 100);
    assert.equal((await lstat(bridge.socket)).mode & 0o777, 0o600);
    const response = await new Promise<string>((resolve, reject) => {
      const req = request({ socketPath: bridge.socket, path: "/tool", method: "POST", headers: { authorization: `Bearer ${bridge.token}` } }, res => {
        let text = "";

        res.on("data", part => text += part); res.on("end", () => resolve(text)); res.on("error", reject);
      });

      req.on("error", reject); req.end(JSON.stringify({ name: "fixture", callId: "read", args: { bounded: true } }));
    });

    assert.deepEqual(JSON.parse(response), { value: { echoed: { bounded: true } } });
  } finally { await bridge.close(); await bridge.close(); }

  await assert.rejects(lstat(bridge.socket), { code: "ENOENT" });
});

test("checkpoint quiescence denies new calls and waits for admitted effects and evidence; aborted waits stay closed", { timeout: 10000 }, async () => {
  let entered!: () => void, finish!: () => void, flushed!: () => void;
  const started = new Promise<void>(ok => { entered = ok; });
  const work = new Promise<void>(ok => { finish = ok; });
  const evidence = new Promise<void>(ok => { flushed = ok; });
  let calls = 0;
  const bridge = await serveTools(`/tmp/${"checkpoint-quiescence-".repeat(10)}/socket`, {
    async call() { calls++; entered(); await work;

      return { complete: true }; },
  }, { names: ["fixture"], evidence: { scope: () => ({}), begin: async () => async () => { await evidence; } } as any });
  const call = () => new Promise<number>((ok, fail) => {
    const req = request({ socketPath: bridge.socket, path: "/tool", method: "POST", headers: { authorization: `Bearer ${bridge.token}` } }, res => {
      res.resume(); res.on("end", () => ok(res.statusCode!)); res.on("error", fail);
    });

    req.on("error", fail); req.end(JSON.stringify({ name: "fixture", callId: "write", args: {} }));
  });

  try {
    const pending = call();

    await started;
    const controller = new AbortController(), reason = new Error('cannot wait');
    const interrupted = bridge.quiesce(controller.signal);

    controller.abort(reason);
    await assert.rejects(interrupted, error => error === reason);
    assert.equal(await call(), 403);
    let drained = false;
    const stopped = bridge.quiesce().then(() => { drained = true; });

    finish();
    await new Promise(ok => setImmediate(ok));
    assert.equal(drained, false, 'finished task work alone is not a checkpoint boundary');
    flushed();
    assert.equal(await pending, 200); await stopped;
    assert.equal(drained, true); assert.equal(calls, 1);
    assert.equal(await call(), 403);
  } finally { finish(); flushed(); await bridge.close(); }
});
