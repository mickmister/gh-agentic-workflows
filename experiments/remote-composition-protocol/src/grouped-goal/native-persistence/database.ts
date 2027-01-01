import { Pool, type PoolConfig, type PoolClient } from 'pg';

export interface NativeNamespace {
  /** Trusted deployment configuration, never model/browser input. */
  schema: string;
  pool: PoolConfig;
  /** Trusted admission registry. Must decide ownership of the entire opaque key. */
  authorizeLogId: (logId: string) => boolean;
  /** Explicit tenants permitted in this namespace, including '' for default. */
  tenants: ReadonlyArray<string> | ((tenantId: string) => boolean);
  pollMs?: number;
}

export function identifier(value: string): string {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(value)) throw new TypeError('Unsafe PostgreSQL identifier');

  return `"${value}"`;
}

export function json(value: unknown): string {
  // Match native JSON-copy behavior, including top-level undefined rejection.
  const text = JSON.stringify(value);

  JSON.parse(text as string);

  return text;
}

export function milliseconds(value: number, zero = false): void {
  if (!Number.isFinite(value) || (zero ? value < 0 : value <= 0)) throw new RangeError('Invalid duration');
}

export class NativeDatabase {
  readonly pool: Pool;
  readonly schema: string;
  private readonly authorizeTenant: (id: string) => boolean;
  readonly pollMs: number;
  private readonly authorize: (id: string) => boolean;
  private closing = false;
  private readonly disposers = new Set<() => void>();
  private closePromise?: Promise<void>;
  private activeOperations = 0;
  private drained?: () => void;
  constructor(options: NativeNamespace) {
    this.schema = identifier(options.schema);
    this.authorize = options.authorizeLogId;
    const tenants = options.tenants;
    const allowed = typeof tenants === 'function' ? tenants : new Set(tenants);

    this.authorizeTenant = typeof allowed === 'function' ? allowed : id => allowed.has(id);
    this.pollMs = options.pollMs ?? 25;

    if (!Number.isFinite(this.pollMs) || this.pollMs < 5) throw new RangeError('Invalid polling interval');

    this.pool = new Pool(options.pool);
  }
  table(name: string): string { return `${this.schema}.${identifier(name)}`; }
  open(): void { if (this.closing) throw new Error('Native persistence is closed'); }
  log(id: string): void {
    this.open();
    this.checkLog(id);
  }
  /** Authority check for results of an already admitted operation, even while draining. */
  checkLog(id: string): void {
    if (!this.authorize(id)) throw new Error('Log outside admitted namespace');
  }
  tenant(id = ''): string {
    this.open();

    if (!this.authorizeTenant(id)) throw new Error('Tenant outside admitted namespace');

    return id;
  }
  track(dispose: () => void): () => void {
    this.open(); this.disposers.add(dispose);

    return () => { dispose(); this.disposers.delete(dispose); };
  }
  /** Admit synchronously before any connection wait; close drains this one lifecycle. */
  async operation<T>(run: () => Promise<T>): Promise<T> {
    this.open();
    this.activeOperations++;

    try { return await run(); }
    finally { if (--this.activeOperations === 0) this.drained?.(); }
  }
  async transaction<T>(run: (client: PoolClient) => Promise<T>, readOnly = false): Promise<T> {
    return this.operation(async () => {
    let client: PoolClient | undefined;

    try {
      client = await this.pool.connect();
      await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
      const value = await run(client);

      await client.query('COMMIT');

      return value;
    } catch (error) {
      try { await client?.query('ROLLBACK'); } catch { /* retain original failure */ }

      throw error;
    } finally {
      client?.release();
    }
    });
  }
  /** Explicit setup. Run with a migration role; runtime pools need only this schema. */
  async migrate(): Promise<void> {
    await this.transaction(async c => {
      // Serialize even the first schema creation: IF NOT EXISTS alone races in pg_namespace.
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [this.schema]);
      await c.query(`CREATE SCHEMA IF NOT EXISTS ${this.schema}`);
      await c.query(`CREATE TABLE IF NOT EXISTS ${this.table('hlog_owner')} (
        log_id text PRIMARY KEY, epoch bigint NOT NULL DEFAULT 0, head bigint NOT NULL DEFAULT 0,
        first_seq bigint NOT NULL DEFAULT 1, harness text, owner_id text, expires_at timestamptz,
        released boolean NOT NULL DEFAULT false, deleted boolean NOT NULL DEFAULT false,
        affinity text, wake_at timestamptz, change_version bigint NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS ${this.table('hlog_records')} (
          log_id text NOT NULL, seq bigint NOT NULL, record text NOT NULL, PRIMARY KEY(log_id,seq));
        CREATE TABLE IF NOT EXISTS ${this.table('hlog_offers')} (
          id bigserial PRIMARY KEY, log_id text NOT NULL, input_id text NOT NULL, record text NOT NULL,
          offered_at timestamptz NOT NULL DEFAULT clock_timestamp(), consumed boolean NOT NULL DEFAULT false,
          UNIQUE(log_id,input_id));
        CREATE TABLE IF NOT EXISTS ${this.table('hlog_snapshot')} (
          log_id text PRIMARY KEY, snapshot text NOT NULL);
        CREATE TABLE IF NOT EXISTS ${this.table('hlog_hosts')} (
          host_id text PRIMARY KEY, expires_at timestamptz NOT NULL);
        CREATE TABLE IF NOT EXISTS ${this.table('hsession')} (
          tenant_id text NOT NULL, thread_id text NOT NULL, entry text NOT NULL, revision text NOT NULL,
          PRIMARY KEY(tenant_id,thread_id));`);
    });
  }
  /** Stops subscriptions, drains every admitted operation, then ends the pool. Idempotent. */
  close(): Promise<void> {
    if (!this.closePromise) {
      this.closing = true;
      for (const dispose of this.disposers) dispose();
      this.disposers.clear();
      this.closePromise = (async () => {
        if (this.activeOperations) await new Promise<void>(resolve => { this.drained = resolve; });

        await this.pool.end();
      })();
    }

    return this.closePromise;
  }
}
