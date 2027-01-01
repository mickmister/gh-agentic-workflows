import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transfer, disk, objectKey } from './transfer.ts';

for (const mode of ['ok', 'conflict', 'disconnect', 'bad-hash', 'bad-length', 'get-failure']) test(mode, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'adoption-'));

  try {
    const bytes = Buffer.from('private fixture'); let puts = 0, gets = 0;
    const storage = { async put(input: any) { puts++; assert.equal(input.IfNoneMatch, '*'); assert.equal(input.Body, bytes);

        if (['conflict', 'disconnect'].includes(mode)) throw Error('SENTINEL_SECRET'); },
      async get(input: any) { gets++; assert.equal(input.Key, 'task/run/attempt');

        if (mode === 'get-failure') throw Error('SENTINEL_SECRET');

        return { Body: { async transformToByteArray() { return mode === 'bad-hash' ? Buffer.alloc(bytes.length) : mode === 'bad-length' ? Buffer.alloc(1) : bytes; } } }; } };
    const intent = join(dir, 'intent');
    const call = () => transfer(storage, 'bucket', 'task/run/attempt', bytes, intent);

    if (mode === 'ok') await call(); else await assert.rejects(call, /do not replay/);

    await assert.rejects(call); assert.equal(puts, 1); assert.equal(gets, ['conflict', 'disconnect'].includes(mode) ? 0 : 1);
    const record = readFileSync(intent, 'utf8');

    assert(!record.includes('SENTINEL')); assert.equal(JSON.parse(record).state, 'reconciliation-needed');

    if (mode === 'ok') assert.equal(JSON.parse(readFileSync(`${intent}.ack`, 'utf8')).state, 'readback-verified');
  } finally { rmSync(dir, { recursive: true }); }
});

test('empty and nonempty prefix joining and traversal refusal', () => {
  const tail = 'task-16a.12.7.22.10.9.5/12/3/native-evidence.json.gz';

  assert.equal(objectKey('', '12', '3'), tail);
  assert.equal(objectKey('private/cache///', '12', '3'), `private/cache/${tail}`);
  for (const prefix of ['/absolute', '../bad', 'a/../bad', 'a/./bad']) assert.throws(() => objectKey(prefix, '12', '3'));
});
test('actual persistence syscall ordering and every pre-PUT failure', async () => {
  // Real tiny files, with an injected fault at every syscall before PUT.
  let steps = 0;

  for (let failAt = -1; failAt < steps || failAt === -1; failAt++) {
    const dir = mkdtempSync(join(tmpdir(), 'adoption-io-'));
    const events: string[] = [], descriptors = new Map<number, string>();
    let calls = 0, puts = 0;

    const before = (event: string) => { events.push(event);

      if (calls++ === failAt) throw Error('injected persistence failure'); };

    const io = {
      openSync: ((path: string, flags: string, mode?: number) => { before(`open:${path.split('/').at(-1)}:${flags}`); const fd = disk.openSync(path, flags, mode);

        descriptors.set(fd, path.split('/').at(-1)!);

        return fd; }) as typeof disk.openSync,
      writeFileSync: ((fd: number, data: any) => { before(`write:${descriptors.get(fd)}`); disk.writeFileSync(fd, data); }) as typeof disk.writeFileSync,
      fsyncSync: (fd: number) => { before(`fsync:${descriptors.get(fd)}`); disk.fsyncSync(fd); },
      closeSync: (fd: number) => { // close even when fault-injecting; do not leak test descriptors.
        disk.closeSync(fd); before(`close:${descriptors.get(fd)}`); descriptors.delete(fd);
      },
    };
    const bytes = Buffer.from('tiny');

    try {
      const call = () => transfer({ async put() { puts++; events.push('PUT'); }, async get() { return { Body: { async transformToByteArray() { return bytes; } } }; } }, 'bucket', 'key', bytes, join(dir, 'intent'), io);

      if (failAt === -1) {
        await call(); steps = events.indexOf('PUT');
        const beforePut = events.slice(0, steps);

        assert(beforePut.indexOf('fsync:sealed.json.gz') < beforePut.indexOf('open:intent:wx'));
        assert(beforePut.indexOf('fsync:intent') > beforePut.indexOf('write:intent'));
        assert.equal(beforePut.filter(e => e.startsWith('fsync:')).length, 5); // parent, sealed, directory, intent, directory
        assert.equal(readFileSync(join(dir, 'sealed.json.gz')).toString(), 'tiny');
      } else { await assert.rejects(call); assert.equal(puts, 0); }
    } finally { rmSync(dir, { recursive: true }); }
  }
});

test('acknowledgement persistence failure preserves original intent and forbids replay', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'adoption-ack-'));

  try {
    const bytes = Buffer.from('tiny'); let puts = 0;
    const storage = { async put() { puts++; }, async get() { return { Body: { async transformToByteArray() { return bytes; } } }; } };
    const io = { ...disk, openSync: ((path: string, flags: string, mode?: number) => {
      if (path.endsWith('.ack')) throw Error('SENTINEL_SECRET');

      return disk.openSync(path, flags, mode);
    }) as typeof disk.openSync };
    const intent = join(dir, 'intent');

    await assert.rejects(() => transfer(storage, 'bucket', 'key', bytes, intent, io), /do not replay/);
    const original = readFileSync(intent, 'utf8');

    assert.equal(JSON.parse(original).state, 'reconciliation-needed'); assert(!original.includes('SENTINEL'));
    await assert.rejects(() => transfer(storage, 'bucket', 'key', bytes, intent));
    assert.equal(readFileSync(intent, 'utf8'), original); assert.equal(puts, 1);
  } finally { rmSync(dir, { recursive: true }); }
});
