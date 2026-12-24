import { parse } from 'pg-connection-string';

export class ProofError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}

export function requireValue(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];

  if (!value || value.length > 8192) throw new ProofError('CONFIG_REQUIRED');

  return value;
}

export function identity(env: NodeJS.ProcessEnv) {
  const repository = requireValue(env, 'GITHUB_REPOSITORY');
  const runId = requireValue(env, 'GITHUB_RUN_ID');
  const runAttempt = requireValue(env, 'GITHUB_RUN_ATTEMPT');
  const sha = requireValue(env, 'GITHUB_SHA');

  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^\d{1,24}$/.test(runId) ||
      !/^\d{1,12}$/.test(runAttempt) || !/^[a-f0-9]{40}$/.test(sha)) {
    throw new ProofError('CONFIG_IDENTITY');
  }

  return {
    key: `${repository}:${runId}:${runAttempt}`,
    sha,
    payload: JSON.stringify({ proof: 'fly-mpg-persistence-v1', repository, runId, runAttempt, sha }),
  };
}

export function configuration(env: NodeJS.ProcessEnv) {
  const token = requireValue(env, 'FLY_API_TOKEN');
  const cluster = requireValue(env, 'FLY_MPG_CLUSTER_ID');

  if (!/^[A-Za-z0-9_-]{1,128}$/.test(cluster)) throw new ProofError('CONFIG_CLUSTER');

  let original: URL;

  try { original = new URL(requireValue(env, 'WORKFLOW_DATABASE_URL')); }
  catch { throw new ProofError('CONFIG_DATABASE_URL'); }

  if (!['postgres:', 'postgresql:'].includes(original.protocol) || !original.hostname ||
      !original.username || !original.password || original.pathname.length < 2) {
    throw new ProofError('CONFIG_DATABASE_URL');
  }

  // Only the endpoint changes. URL options, escaped credentials and database survive.
  // Prevent URL options from secretly bypassing the job-owned proxy endpoint.
  for (const name of ['host', 'hostaddr', 'port', 'user', 'password', 'database', 'connectionString']) {
    if (original.searchParams.has(name)) throw new ProofError('CONFIG_ENDPOINT_OVERRIDE');
  }

  const routed = new URL(original);

  routed.hostname = '127.0.0.1';
  routed.port = '16380';

  // No implicit TLS downgrade. Explicit URL TLS settings remain authoritative.
  if (!routed.searchParams.has('sslmode') && !routed.searchParams.has('ssl')) {
    routed.searchParams.set('sslmode', 'verify-full');
  }

  const database = parse(routed.toString());

  if (database.ssl) {
    database.ssl = { ...(typeof database.ssl === 'object' ? database.ssl : {}), servername: original.hostname };
  }

  return { token, cluster, database: {
    ...database,
    connectionTimeoutMillis: 4000,
    statement_timeout: 5000,
    lock_timeout: 3000,
    query_timeout: 7000,
    application_name: database.application_name || 'fly-postgres-persistence-proof',
  }, identity: identity(env) };
}

// Deliberately never include message, stack, cause, supplied codes or process output.
export function safeCode(error: unknown): string {
  if (error instanceof ProofError && /^[A-Z_]{1,48}$/.test(error.code)) return error.code;

  const code = (error as { code?: unknown } | null)?.code;
  const allowed = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND',
    'EADDRINUSE', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT',
    '28P01', '28000', '42501', '42P01', '23505', '55P03', '57014', '3D000']);

  return typeof code === 'string' && allowed.has(code) ? code : 'UNCLASSIFIED';
}

export interface Database {
  query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>;
}
export const table = 'fly_persistence_proof_v1.records';

export async function writeProof(db: Database, proof: ReturnType<typeof identity>) {
  await db.query('CREATE SCHEMA IF NOT EXISTS fly_persistence_proof_v1');
  await db.query(`CREATE TABLE IF NOT EXISTS ${table} (
    proof_key text PRIMARY KEY CHECK (length(proof_key) <= 512),
    source_sha text NOT NULL CHECK (length(source_sha) = 40),
    payload text NOT NULL CHECK (length(payload) <= 2048),
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  // No upsert: a duplicate write is not fresh persistence evidence.
  const result = await db.query(`INSERT INTO ${table} (proof_key, source_sha, payload)
    VALUES ($1, $2, $3) RETURNING proof_key, source_sha, payload`, [proof.key, proof.sha, proof.payload]);

  verify(result.rows, proof);
}

function verify(rows: any[], proof: ReturnType<typeof identity>) {
  if (rows.length !== 1 || rows[0].proof_key !== proof.key ||
      rows[0].source_sha !== proof.sha || rows[0].payload !== proof.payload) {
    throw new ProofError('PAYLOAD_MISMATCH');
  }
}

export async function readAndDeleteProof(db: Database, proof: ReturnType<typeof identity>) {
  await db.query('BEGIN');

  try {
    const result = await db.query(`SELECT proof_key, source_sha, payload FROM ${table}
      WHERE proof_key = $1 FOR UPDATE`, [proof.key]);

    verify(result.rows, proof);
    const deleted = await db.query(`DELETE FROM ${table}
      WHERE proof_key = $1 AND source_sha = $2 AND payload = $3
      RETURNING proof_key, source_sha, payload`, [proof.key, proof.sha, proof.payload]);

    verify(deleted.rows, proof);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});

    throw error;
  }
}

export interface ReadyClient extends Database { connect(): Promise<void>; end(): Promise<void> }

export async function waitForDatabase(
  createClient: () => ReadyClient,
  alive: () => boolean,
  pause: () => Promise<void>,
  attempts = 12,
): Promise<ReadyClient> {
  let lastError: unknown = new ProofError('DATABASE_NOT_READY');

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (!alive()) throw new ProofError('PROXY_EXITED');

    const client = createClient();

    try {
      await client.connect();
      const result = await client.query('SELECT 1 AS ready');

      if (!alive()) throw new ProofError('PROXY_EXITED');

      if (result.rows[0]?.ready !== 1) throw new ProofError('DATABASE_NOT_READY');

      return client;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => {});

      if (!alive()) throw new ProofError('PROXY_EXITED');
    }

    if (attempt + 1 < attempts) await pause();
  }

  throw lastError;
}
