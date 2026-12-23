import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transfer } from './transfer.ts';
for (const mode of ['ok', 'conflict', 'disconnect', 'bad-hash', 'bad-length', 'get-failure']) test(mode, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'adoption-'));
  try {
    const bytes = Buffer.from('private fixture'); let puts = 0, gets = 0;
    const storage = { async put(input: any) { puts++; assert.equal(input.IfNoneMatch, '*'); assert.equal(input.Body, bytes); if (['conflict', 'disconnect'].includes(mode)) throw Error('SENTINEL_SECRET'); },
      async get(input: any) { gets++; assert.equal(input.Key, 'task/run/attempt'); if (mode === 'get-failure') throw Error('SENTINEL_SECRET'); return { Body: { async transformToByteArray() { return mode === 'bad-hash' ? Buffer.alloc(bytes.length) : mode === 'bad-length' ? Buffer.alloc(1) : bytes; } } }; } };
    const intent = join(dir, 'intent');
    const call = () => transfer(storage, 'bucket', 'task/run/attempt', bytes, intent);
    if (mode === 'ok') await call(); else await assert.rejects(call, /do not replay/);
    await assert.rejects(call); assert.equal(puts, 1); assert.equal(gets, ['conflict', 'disconnect'].includes(mode) ? 0 : 1);
    const record = readFileSync(intent, 'utf8'); assert(!record.includes('SENTINEL')); assert.equal(JSON.parse(record).state, mode === 'ok' ? 'readback-verified' : 'reconciliation-needed');
  } finally { rmSync(dir, { recursive: true }); }
});
