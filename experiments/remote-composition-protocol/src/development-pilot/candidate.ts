import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

export const fixtureTest = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answer } from './answer.mjs';
test('answer is 42', () => assert.equal(answer(), 42));
`;

/** Bound reads, reject symlinks/non-files. Never load candidate as a JS module. */
export async function readFixtureFile(cwd: string, name: 'answer.mjs' | 'answer.test.mjs') {
  const file = await open(join(cwd, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

  try {
    const stat = await file.stat();

    if (!stat.isFile() || stat.size > 4096) throw Error('Unsafe fixture file');

    const buffer = Buffer.alloc(4097);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);

    if (bytesRead > 4096) throw Error('Unsafe fixture file size');

    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await file.close();
  }
}

/** Deliberately tiny candidate language: one exported arrow returning a small integer. */
export function parseCandidate(source: string): number {
  const match = /^export const answer = \(\) => (0|[1-9][0-9]{0,2});\n?$/.exec(source);

  if (!match || match[0] !== source) throw Error('Unsafe candidate: expected only export const answer = () => INTEGER;');

  return Number(match[1]);
}

export async function snapshotCandidate(cwd: string) {
  if (await readFixtureFile(cwd, 'answer.test.mjs') !== fixtureTest) throw Error('Fixture test modified');

  const source = await readFixtureFile(cwd, 'answer.mjs');

  return { source, value: parseCandidate(source) };
}
