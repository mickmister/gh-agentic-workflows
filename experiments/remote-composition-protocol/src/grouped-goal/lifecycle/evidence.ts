import { mkdir, open, rename, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { retainRemoteEvidence, retainedChunkKeys, type RetainedFile } from '../../../../../packages/workflow-runtime/src/remote-retention.ts';
import type { RemoteS3Records } from '../../../../../packages/workflow-runtime/src/remote-records.ts';
import type { RemoteRunnerClaim } from '../../../../../packages/workflow-runtime/src/remote-receiver.ts';
import { remoteDigest } from '../../../../../packages/workflow-tools/src/remote-contract.ts';

export type ArchiveRef = { key: string; digest: string; version: string; files: number; bytes: number };
export class RetentionFailure extends Error { readonly kind = 'retention-failure'; }
/** Host-only binding. The product writer owns chunking, immutability, indexes and uncertain PUT reconciliation. */
export class PrivateEvidence {
  constructor(readonly store: RemoteS3Records) {}
  async retain(execution: string, claim: RemoteRunnerClaim, stoppedRoot: string): Promise<ArchiveRef> {
    const result = await retainRemoteEvidence(this.store, execution, claim, stoppedRoot);

    if (!result.usage.retentionComplete) throw new RetentionFailure(JSON.stringify(result));

    return { key: result.key, digest: result.digest, version: result.version!, files: result.files, bytes: result.bytes };
  }
  /** Restore only into a new private staging directory; publish it after all readbacks verify.
   * Never writes through a caller's preexisting tree, links or partially restored state. */
  async restore(ref: ArchiveRef, destination: string, expected: { execution: string; owner: string; fence: number; specDigest: string }) {
    const namespace = `${await this.store.namespace()}evidence/${expected.execution}/${expected.owner}/`;

    if (ref.key !== `${namespace}manifest-${ref.digest}.json`) throw new RetentionFailure('Manifest authority/digest mismatch: foreign namespace or manifest identity');

    const object = await this.store.get(ref.key);

    if (!object || object.version !== ref.version) throw new RetentionFailure('Missing/stale manifest');

    const manifest = JSON.parse(object.text);

    if (await remoteDigest(manifest) !== ref.digest || manifest.version !== 1 || !Array.isArray(manifest.files)
      || manifest.execution !== expected.execution || manifest.owner !== expected.owner || manifest.fence !== expected.fence
      || manifest.specDigest !== expected.specDigest || manifest.files.length !== ref.files || manifest.bytes !== ref.bytes) throw new RetentionFailure('Manifest authority/digest mismatch');

    const staging = destination + '.restore-' + randomUUID();

    await mkdir(staging, { mode: 0o700 });
    let total = 0;
    const seen = new Set<string>();

    try {
      for (const file of manifest.files as RetainedFile[]) {
        if (!file.path || file.path.split('/').some(p => !p || p === '.' || p === '..' || /[\\\x00-\x1f]/.test(p))
          || seen.has(file.path) || !Number.isSafeInteger(file.bytes) || file.bytes < 0) throw new RetentionFailure('Unsafe file manifest');

        seen.add(file.path);
        const prefix = ref.key.slice(0, ref.key.lastIndexOf('/') + 1);

        if (file.index && !file.index.prefix.startsWith(prefix + 'indexes/')) throw new RetentionFailure('Foreign evidence index');

        const parts = file.path.split('/');

        parts.pop();
        await mkdir(join(staging, ...parts), { recursive: true, mode: 0o700 });
        const output = await open(join(staging, file.path), 'wx', 0o600);
        const encoded = createHash('sha256').update('{"base64":"');
        let bytes = 0, carry = Buffer.alloc(0);

        try {
          for await (const key of retainedChunkKeys(this.store, file)) {
            if (!key.startsWith(ref.key.slice(0, ref.key.lastIndexOf('/') + 1) + 'chunks/')) throw new RetentionFailure('Foreign evidence chunk');

            const chunk = await this.store.get(key);

            if (!chunk) throw new RetentionFailure('Missing chunk');

            const value = JSON.parse(chunk.text);

            if (typeof value.base64 !== 'string' || !key.endsWith('/' + await remoteDigest(value) + '.json')) throw new RetentionFailure('Corrupt chunk');

            const data = Buffer.from(value.base64, 'base64');

            if (data.toString('base64') !== value.base64) throw new RetentionFailure('Invalid chunk encoding');

            bytes += data.length;

            if (bytes > file.bytes) throw new RetentionFailure('Excess file bytes');

            await output.writeFile(data);
            const joined = Buffer.concat([carry, data]), end = joined.length - joined.length % 3;

            encoded.update(joined.subarray(0, end).toString('base64')); carry = joined.subarray(end);
          }

          encoded.update(carry.toString('base64')).update('"}');

          if (bytes !== file.bytes || encoded.digest('hex') !== file.digest) throw new RetentionFailure('File readback mismatch');

          total += bytes;
          await output.sync();
        } finally { await output.close(); }
      }

      if (total !== ref.bytes) throw new RetentionFailure('Archive byte mismatch');

      // rename refuses a nonempty target, but also explicitly reject an existing empty directory.
      const { lstat } = await import('node:fs/promises');

      try { await lstat(destination);

        throw new RetentionFailure('Restore destination exists'); } catch (e: any) { if (e.code !== 'ENOENT') throw e; }

      await rename(staging, destination);
    } catch (error) { await rm(staging, { recursive: true, force: true });

      throw error; }
  }
}
