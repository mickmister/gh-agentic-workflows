import type { PoolClient } from 'pg';
import { LogConflictError, LogTruncatedError, OwnershipLostError, type LogStore, type OrphanedLog } from '@tanstack/ai-persistence';
import { NativeDatabase, json, milliseconds } from './database.ts';

type Owner = { log_id: string; epoch: string; head: string; first_seq: string; harness: string | null;
  owner_id: string | null; released: boolean; deleted: boolean; affinity: string | null; live: boolean; change_version: string };

export class PostgresLogStore implements LogStore {
  constructor(readonly database: NativeDatabase) {}
  private t(name: string) { return this.database.table(name); }
  private async locked<T>(logId: string, run: (c: PoolClient, owner: Owner) => Promise<T>): Promise<T> {
    this.database.log(logId);

    return this.database.transaction(async c => {
      await c.query(`INSERT INTO ${this.t('hlog_owner')}(log_id) VALUES($1) ON CONFLICT DO NOTHING`, [logId]);
      const { rows } = await c.query<Owner>(`SELECT *, expires_at > clock_timestamp() AS live FROM ${this.t('hlog_owner')} WHERE log_id=$1 FOR UPDATE`, [logId]);

      return run(c, rows[0]!);
    });
  }
  private fence(o: Owner, epoch: number, acquired = false): void {
    if (o.deleted || o.released || Number(o.epoch) !== epoch || (acquired && epoch === 0)) throw new OwnershipLostError(o.log_id, epoch);
  }
  private async changed(c: PoolClient, logId: string): Promise<void> {
    await c.query(`UPDATE ${this.t('hlog_owner')} SET change_version=change_version+1 WHERE log_id=$1`, [logId]);
  }
  async append({ logId, seq, epoch, records, consumes = [] }: Parameters<LogStore['append']>[0]): Promise<void> {
    // Native unconditional no-op, including no authorization/DB access.
    if (!records.length && !consumes.length) return;

    await this.locked(logId, async (c, o) => {
      this.fence(o, epoch);

      if (seq !== Number(o.head) + 1) throw new LogConflictError(logId, seq);

      for (const id of consumes) {
        const result = await c.query(`SELECT 1 FROM ${this.t('hlog_offers')} WHERE log_id=$1 AND input_id=$2 AND NOT consumed`, [logId, id]);

        if (!result.rowCount) throw new TypeError('Input is not a pending offer');
      }

      // Repeated IDs in a single consumes batch are accepted by installed native memory store.
      const copies = records.map(json);

      for (const [i, text] of copies.entries()) await c.query(`INSERT INTO ${this.t('hlog_records')} VALUES($1,$2,$3)`, [logId, seq + i, text]);
      await c.query(`UPDATE ${this.t('hlog_offers')} SET consumed=true WHERE log_id=$1 AND input_id=ANY($2::text[])`, [logId, consumes]);
      await c.query(`UPDATE ${this.t('hlog_owner')} SET head=$2 WHERE log_id=$1`, [logId, seq + copies.length - 1]);
      await this.changed(c, logId);
    });
  }
  async read({ logId, after = 0, limit }: Parameters<LogStore['read']>[0]) {
    this.database.log(logId);

    return this.database.transaction(async c => {
      const o = await c.query(`SELECT first_seq FROM ${this.t('hlog_owner')} WHERE log_id=$1`, [logId]);
      const first = Number(o.rows[0]?.first_seq ?? 1);

      if (after < first - 1) throw new LogTruncatedError(logId, first);

      const { rows } = await c.query(`SELECT seq,record FROM ${this.t('hlog_records')} WHERE log_id=$1 AND seq>$2 ORDER BY seq LIMIT $3`, [logId, after, limit ?? null]);

      return rows.map(r => ({ seq: Number(r.seq), record: JSON.parse(r.record) }));
    }, true);
  }
  subscribe({ logId, listener }: Parameters<LogStore['subscribe']>[0]): () => void {
    this.database.log(logId);
    let active = true, busy = false, version = '0';

    // Start baseline query synchronously so subsequent writes are observed. Retained
    // monotonic versions recover lost notifications without a standing LISTEN client.
    const poll = async () => {
      if (!active || busy) return;

      busy = true;

      try {
        await this.database.operation(async () => {
        const result = await this.database.pool.query(`SELECT change_version FROM ${this.t('hlog_owner')} WHERE log_id=$1`, [logId]);
        const next = result.rows[0]?.change_version ?? '0';

        if (active && next !== version) {
          version = next;

          try { listener(); } catch (error) { console.error('[ai-persistence] log listener failed', error); }
        }
        });
      } catch (error) { if (active) console.error('[ai-persistence] log poll failed', error); }
      finally { busy = false; }
    };

    void poll();
    const timer = setInterval(() => { void poll(); }, this.database.pollMs);

    return this.database.track(() => { active = false; clearInterval(timer); });
  }
  async acquireOwnership({ logId, harness, ownerId, ttlMs, affinity }: Parameters<LogStore['acquireOwnership']>[0]) {
    milliseconds(ttlMs);

    return this.locked(logId, async (c, o) => {
      if (o.affinity !== null && o.affinity !== affinity) {
        const live = await c.query(`SELECT 1 FROM ${this.t('hlog_hosts')} WHERE host_id=$1 AND expires_at>clock_timestamp()`, [o.affinity]);

        if (live.rowCount) return null;
      }

      const live = o.live && !o.released && !o.deleted;

      if (live && o.owner_id !== ownerId) return null;

      if (live) {
        await c.query(`UPDATE ${this.t('hlog_owner')} SET expires_at=clock_timestamp()+$2*interval '1 millisecond' WHERE log_id=$1`, [logId, ttlMs]);

        return { epoch: Number(o.epoch) };
      }

      const epoch = Number(o.epoch) + 1;
      const expired = o.owner_id !== null && !o.released && o.owner_id !== ownerId;

      await c.query(`UPDATE ${this.t('hlog_owner')} SET epoch=$2, harness=$3, owner_id=$4,
        expires_at=clock_timestamp()+$5*interval '1 millisecond', released=false, deleted=false, wake_at=NULL WHERE log_id=$1`, [logId, epoch, harness, ownerId, ttlMs]);

      return expired ? { epoch, expired: true } : { epoch };
    });
  }
  async renewOwnership({ logId, ownerId, epoch, ttlMs }: Parameters<LogStore['renewOwnership']>[0]) {
    milliseconds(ttlMs);

    return this.locked(logId, async (c, o) => {
      if (o.deleted || o.released || o.owner_id !== ownerId || Number(o.epoch) !== epoch) return false;

      await c.query(`UPDATE ${this.t('hlog_owner')} SET expires_at=clock_timestamp()+$2*interval '1 millisecond' WHERE log_id=$1`, [logId, ttlMs]);

      return true;
    });
  }
  async releaseOwnership({ logId, ownerId, epoch, wakeInMs }: Parameters<LogStore['releaseOwnership']>[0]) {
    if (wakeInMs !== undefined) milliseconds(wakeInMs, true);

    await this.locked(logId, async (c, o) => {
      if (o.deleted || o.released || o.owner_id !== ownerId || Number(o.epoch) !== epoch) return;

      await c.query(`UPDATE ${this.t('hlog_owner')} SET released=true, wake_at=CASE WHEN $2::double precision IS NULL THEN wake_at ELSE clock_timestamp()+$2*interval '1 millisecond' END WHERE log_id=$1`, [logId, wakeInMs ?? null]);
    });
  }
  async pinToWorkers({ logId, epoch, affinity }: Parameters<LogStore['pinToWorkers']>[0]) {
    await this.locked(logId, async (c, o) => {
      this.fence(o, epoch, true);
      await c.query(`UPDATE ${this.t('hlog_owner')} SET affinity=$2 WHERE log_id=$1`, [logId, affinity]);
    });
  }
  async markHostAlive({ hostId, ttlMs }: Parameters<LogStore['markHostAlive']>[0]) {
    milliseconds(ttlMs);
    await this.database.transaction(async c => {
      await c.query(`INSERT INTO ${this.t('hlog_hosts')} VALUES($1,clock_timestamp()+$2*interval '1 millisecond') ON CONFLICT(host_id) DO UPDATE SET expires_at=excluded.expires_at`, [hostId, ttlMs]);
    });
  }
  async listLogsWithoutOwner({ limit, harnesses, affinity }: Parameters<LogStore['listLogsWithoutOwner']>[0]): Promise<OrphanedLog[]> {
    return this.database.operation(async () => {
    const { rows } = await this.database.pool.query(`WITH due AS (
      SELECT o.log_id,o.harness, CASE
        WHEN NOT o.released AND o.expires_at<=clock_timestamp() THEN 'expired'
        WHEN p.offered_at IS NOT NULL THEN 'offered'
        WHEN o.released AND o.wake_at<=clock_timestamp() THEN 'wake' END AS reason,
        CASE WHEN NOT o.released AND o.expires_at<=clock_timestamp() THEN o.expires_at
          WHEN p.offered_at IS NOT NULL THEN p.offered_at ELSE o.wake_at END AS due_at
      FROM ${this.t('hlog_owner')} o
      LEFT JOIN LATERAL (SELECT offered_at FROM ${this.t('hlog_offers')} WHERE log_id=o.log_id AND NOT consumed ORDER BY id LIMIT 1) p ON true
      WHERE NOT o.deleted AND (o.released OR o.expires_at IS NULL OR o.expires_at<=clock_timestamp())
        AND ($1::text[] IS NULL OR o.harness=ANY($1))
        AND (o.affinity IS NULL OR o.affinity=$2 OR NOT EXISTS (
          SELECT 1 FROM ${this.t('hlog_hosts')} h WHERE h.host_id=o.affinity AND h.expires_at>clock_timestamp())))
      SELECT log_id,harness,reason FROM due WHERE reason IS NOT NULL ORDER BY due_at,log_id COLLATE "C" LIMIT $3`, [harnesses ?? null, affinity ?? null, limit]);

    // Schema ownership is the scan authority boundary; a registry mismatch fails
    // the scan rather than pretending post-filtering is native tenant isolation.
    for (const row of rows) this.database.checkLog(row.log_id);

    return rows.map(r => ({ logId: r.log_id, harness: r.harness, reason: r.reason }));
    });
  }
  async offerInput({ logId, harness, inputId, record }: Parameters<LogStore['offerInput']>[0]) {
    return this.locked(logId, async (c, o) => {
      const text = json(record);

      if (o.deleted) return 'deleted' as const;

      const previous = await c.query(`SELECT record FROM ${this.t('hlog_offers')} WHERE log_id=$1 AND input_id=$2`, [logId, inputId]);

      if (previous.rowCount) return previous.rows[0].record === text ? 'duplicate' as const : 'conflict' as const;

      await c.query(`INSERT INTO ${this.t('hlog_offers')}(log_id,input_id,record) VALUES($1,$2,$3)`, [logId, inputId, text]);
      await c.query(`UPDATE ${this.t('hlog_owner')} SET harness=COALESCE(harness,$2) WHERE log_id=$1`, [logId, harness]);
      await this.changed(c, logId);

      return 'offered' as const;
    });
  }
  async listOfferedInputs({ logId }: Parameters<LogStore['listOfferedInputs']>[0]) {
    this.database.log(logId);

    return this.database.operation(async () => {
      const { rows } = await this.database.pool.query(`SELECT input_id,record,extract(epoch FROM offered_at)*1000 AS offered_at FROM ${this.t('hlog_offers')} WHERE log_id=$1 AND NOT consumed ORDER BY id`, [logId]);

      return rows.map(r => ({ inputId: r.input_id, record: JSON.parse(r.record), offeredAt: Number(r.offered_at) }));
    });
  }
  async getSnapshot({ logId }: Parameters<LogStore['getSnapshot']>[0]) {
    this.database.log(logId);

    return this.database.operation(async () => {
      const { rows } = await this.database.pool.query(`SELECT snapshot FROM ${this.t('hlog_snapshot')} WHERE log_id=$1`, [logId]);

      return rows.length ? JSON.parse(rows[0].snapshot) : null;
    });
  }
  async putSnapshot({ logId, epoch, seq, version, state }: Parameters<LogStore['putSnapshot']>[0]) {
    await this.locked(logId, async (c, o) => {
      this.fence(o, epoch, true);

      if (seq < Number(o.first_seq) - 1 || seq > Number(o.head)) throw new RangeError('Snapshot outside retained range');

      const text = json({ seq, version, state });

      await c.query(`INSERT INTO ${this.t('hlog_snapshot')} VALUES($1,$2) ON CONFLICT(log_id) DO UPDATE SET snapshot=excluded.snapshot`, [logId, text]);
    });
  }
  async truncate({ logId, epoch, beforeSeq }: Parameters<LogStore['truncate']>[0]) {
    await this.locked(logId, async (c, o) => {
      this.fence(o, epoch, true);
      const snapshot = await c.query(`SELECT snapshot FROM ${this.t('hlog_snapshot')} WHERE log_id=$1`, [logId]);

      if (!snapshot.rowCount || JSON.parse(snapshot.rows[0].snapshot).seq < beforeSeq - 1) throw new RangeError('Truncation needs covering snapshot');

      await c.query(`DELETE FROM ${this.t('hlog_records')} WHERE log_id=$1 AND seq<$2`, [logId, beforeSeq]);
      await c.query(`UPDATE ${this.t('hlog_owner')} SET first_seq=GREATEST(first_seq,$2) WHERE log_id=$1`, [logId, beforeSeq]);
    });
  }
  /** Native unfenced delete. App must separately guard live/pinned lineage retirement. */
  async deleteLog({ logId }: Parameters<LogStore['deleteLog']>[0]) {
    await this.locked(logId, async (c) => {
      for (const table of ['hlog_records', 'hlog_offers', 'hlog_snapshot']) await c.query(`DELETE FROM ${this.t(table)} WHERE log_id=$1`, [logId]);
      await c.query(`UPDATE ${this.t('hlog_owner')} SET head=0,first_seq=1,released=true,deleted=true,affinity=NULL,wake_at=NULL WHERE log_id=$1`, [logId]);
      await this.changed(c, logId);
    });
  }
}
