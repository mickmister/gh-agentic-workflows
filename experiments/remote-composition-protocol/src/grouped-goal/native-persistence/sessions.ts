import { randomUUID } from 'node:crypto';
import type { SessionIndexStore, SessionIndexEntry, SessionIndexListOptions } from '@tanstack/ai-persistence';
import { NativeDatabase, json } from './database.ts';

const byteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

export class PostgresSessionIndexStore implements SessionIndexStore {
  constructor(readonly database: NativeDatabase) {}
  private get table() { return this.database.table('hsession'); }
  async getVersioned({ tenantId, threadId }: Parameters<SessionIndexStore['get']>[0]) {
    const tenant = this.database.tenant(tenantId);

    return this.database.operation(async () => {
      const { rows } = await this.database.pool.query(`SELECT entry,revision FROM ${this.table} WHERE tenant_id=$1 AND thread_id=$2`, [tenant, threadId]);

      return rows.length ? { entry: JSON.parse(rows[0].entry) as SessionIndexEntry, revision: rows[0].revision as string } : undefined;
    });
  }
  async get(key: Parameters<SessionIndexStore['get']>[0]) { return (await this.getVersioned(key))?.entry; }
  async upsert(entry: SessionIndexEntry): Promise<void> {
    const tenant = this.database.tenant(entry.tenantId), text = json(entry);

    await this.database.transaction(async c => {
      await c.query(`INSERT INTO ${this.table} VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,thread_id) DO UPDATE SET entry=excluded.entry,revision=excluded.revision`, [tenant, entry.threadId, text, randomUUID()]);
    });
  }
  async upsertIf({ entry, revision }: Parameters<SessionIndexStore['upsertIf']>[0]) {
    const tenant = this.database.tenant(entry.tenantId), text = json(entry), next = randomUUID();

    return this.database.transaction(async c => {
      const result = revision === null
        ? await c.query(`INSERT INTO ${this.table} VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [tenant, entry.threadId, text, next])
        : await c.query(`UPDATE ${this.table} SET entry=$3,revision=$4 WHERE tenant_id=$1 AND thread_id=$2 AND revision=$5`, [tenant, entry.threadId, text, next, revision]);

      return result.rowCount ? { ok: true as const, revision: next } : { ok: false as const, reason: 'conflict' as const };
    });
  }
  async delete({ tenantId, threadId }: Parameters<SessionIndexStore['delete']>[0]): Promise<void> {
    const tenant = this.database.tenant(tenantId);

    await this.database.transaction(async c => { await c.query(`DELETE FROM ${this.table} WHERE tenant_id=$1 AND thread_id=$2`, [tenant, threadId]); });
  }
  async list(options: SessionIndexListOptions = {}) {
    const tenant = this.database.tenant(options.tenantId);
    const { cursor, limit, ...filters } = options;
    // Bind cursors to the full authority namespace and normalized filters, not page size.
    const scope = json({ schema: this.database.schema, tenant, memberId: filters.memberId ?? null,
      parentThreadId: filters.parentThreadId === undefined ? ['any'] : [filters.parentThreadId], search: filters.search ?? null,
      harness: filters.harness ?? null, metadata: Object.entries(filters.metadata ?? {}).sort(([a], [b]) => byteOrder(a,b)), withArchived: !!filters.withArchived });
    let last: { updatedAt: number; threadId: string } | undefined;

    if (cursor !== undefined) {
      const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));

      if (decoded.scope !== scope || !Number.isFinite(decoded.updatedAt) || typeof decoded.threadId !== 'string') throw new TypeError('Cursor outside list scope');

      last = decoded;
    }

    return this.database.operation(async () => {
    const { rows } = await this.database.pool.query(`SELECT entry FROM ${this.table} WHERE tenant_id=$1`, [tenant]);
    const entries = rows.map(r => JSON.parse(r.entry) as SessionIndexEntry).filter(e =>
      (filters.withArchived || !e.archived) &&
      (filters.memberId === undefined || e.members.some(m => m.userId === filters.memberId)) &&
      (filters.harness === undefined || e.harness === filters.harness) &&
      (filters.parentThreadId === undefined || (filters.parentThreadId === null ? e.parentThreadId === undefined : e.parentThreadId === filters.parentThreadId)) &&
      (filters.search === undefined || (e.title !== undefined && e.title.toLowerCase().includes(filters.search.toLowerCase()))) &&
      Object.entries(filters.metadata ?? {}).every(([key,value]) => e.metadata?.[key] === value) &&
      (!last || e.updatedAt < last.updatedAt || (e.updatedAt === last.updatedAt && byteOrder(e.threadId, last.threadId) > 0))
    ).sort((a,b) => b.updatedAt - a.updatedAt || byteOrder(a.threadId,b.threadId));
    const page = limit === undefined ? entries : entries.slice(0,limit);
    const truncated = page.length < entries.length;
    const tail = page.at(-1);

    return { entries: page, truncated,
      ...(truncated && tail ? { cursor: Buffer.from(json({ scope, updatedAt: tail.updatedAt, threadId: tail.threadId })).toString('base64url') } : {}) };
    });
  }
}
