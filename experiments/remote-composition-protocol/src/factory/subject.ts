import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { defaultScenario, scenarioSchema, type Scenario } from './api.js';
import { rowSchema, callId } from './protocol.js';
import { errorDiagnostic } from './diagnostics.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const loader = resolve(root, 'node_modules/tsx/dist/loader.mjs');
const frameSchema = z.object({ value: z.unknown().optional(), error: z.string().optional() });

export const operationSchema = z.enum(['reset', 'startParent', 'runChildA', 'runChildB', 'deliverReturns', 'retryNotification', 'snapshot', 'close']);
export type Operation = z.infer<typeof operationSchema>;
export interface Snapshot {
  admittedChildIds: string[]; terminalChildIds: string[]; terminalChildren: { id: string; status: 'ok' | 'failed' }[];
  parentPaused: boolean; parentFinished: boolean; retainedResultIds: string[]; consumedResultIds: string[];
  notificationEffectCount: number; notificationAttempts: number;
}
export class FactorySubject {
  private directory = ''; private server?: ChildProcess; private sink?: Server; private url = ''; private sinkUrl = '';
  private scenario: Scenario = defaultScenario(); private sequence = 0; private effects = new Map<string, string>();
  private pgAdmin?: pg.Pool; private pgDatabase?: string;
  private processDiagnostics = new WeakMap<ChildProcess, () => { stdout: string; stderr: string }>();
  private storeReady = new WeakMap<ChildProcess, Promise<number>>();
  private attempts = 0; private audit: Record<string, unknown>[] = []; private logs: Record<string, unknown>[] = [];
  constructor(private evidence?: string) {}
  private async request(path: string, args: unknown): Promise<unknown> {
    const response = await fetch(`${this.url}${path}`, { method: 'POST', body: JSON.stringify(args), signal: AbortSignal.timeout(10000) });
    const frame = frameSchema.parse(await response.json());

    if (!response.ok) throw Error(frame.error ?? 'RPC error');

    return frame.value;
  }
  private async execution(id: string) {
    return this.request('/store', { method: 'loadExecution', args: [id] });
  }
  private async process(file: string, args: string[], extra: NodeJS.ProcessEnv, persistent = false) {
    const cwd = resolve(this.directory, `process-${++this.sequence}`), home = resolve(cwd, 'home');

    await mkdir(home, { recursive: true });
    const env = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', TZ: 'UTC', HOME: home, TMPDIR: cwd, ...extra };
    const p = spawn(process.execPath, ['--import', loader, resolve(root, file), ...args], { cwd, env, stdio: persistent ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';

    p.stdout!.on('data', chunk => stdout += chunk); p.stderr!.on('data', chunk => stderr += chunk);
    this.processDiagnostics.set(p, () => ({ stdout, stderr }));

    if (persistent) {
      const ready = new Promise<number>((accept, reject) => {
        const fail = (error: unknown) => reject(Error(`Store startup failed: ${JSON.stringify({ error: errorDiagnostic(error), stdout, stderr })}`));

        p.once('error', fail);
        p.once('exit', (code, signal) => fail(Error(`Store exited before readiness: ${code}:${signal}`)));
        p.once('message', message => {
          const frame = z.object({ kind: z.literal('store-ready'), port: z.number().int().min(1).max(65535) }).safeParse(message);

          if (!frame.success) {
            fail(Error('Invalid store readiness frame'));

            return;
          }

          accept(frame.data.port);
        });
      });

      // The caller awaits this promise after spawn; prevent early exit becoming unhandled.
      void ready.catch(() => {});
      this.storeReady.set(p, ready);
    }

    const complete = new Promise<void>((accept, reject) => {
      p.once('error', reject);
      p.once('exit', async (code, signal) => {
        const record = { pid: p.pid, cwd, home, envKeys: Object.keys(env), file, args, code, signal, stdout, stderr };

        this.logs.push(record);

        try { await writeFile(resolve(cwd, 'result.json'), JSON.stringify(record, null, 2)); } catch {}

        if (persistent || code === 0) accept(); else reject(Error(`Job failed: ${JSON.stringify(record)}`));
      });
    });

    if (!persistent) {
      const timeout = setTimeout(() => p.kill('SIGKILL'), 20000);

      try { await complete; } finally { clearTimeout(timeout); }
    } else void complete.catch(() => {});

    return p;
  }
  async reset(raw: unknown = defaultScenario()) {
    await this.close(); this.scenario = scenarioSchema.parse(raw); this.effects.clear(); this.attempts = 0; this.audit = []; this.logs = []; this.sequence = 0;
    this.directory = await mkdtemp(resolve(this.evidence ?? tmpdir(), 'factory-'));
    this.sink = createServer(async (req, res) => {
      try {
        let body = '';

        for await (const chunk of req) body += chunk;

        if (req.url === '/audit') { this.audit.push(z.record(z.string(), z.unknown()).parse(JSON.parse(body))); res.end('{}');

          return; }

        if (req.url !== '/notify') { res.statusCode = 404; res.end();

          return; }

        this.attempts++;
        const key = z.string().min(1).parse(req.headers['idempotency-key']);
        const old = this.effects.get(key);

        if (old !== undefined && old !== body) throw Error('Notification immutable key conflict');

        const reconciled = old !== undefined;

        this.effects.set(key, body);

        if (this.scenario.loseNotificationAck && this.attempts === 1) { req.socket.destroy();

          return; }

        res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ key, reconciled }));
      } catch (error) { res.statusCode = 400; res.end(String(error)); }
    });
    this.sink.listen(0, '127.0.0.1'); await once(this.sink, 'listening');
    const address = this.sink.address();

    if (!address || typeof address === 'string') throw Error('Invalid sink address');

    this.sinkUrl = `http://127.0.0.1:${address.port}`;
    let pgUrl: string | undefined;

    if (process.env.FACTORY_PG_URL) {
      this.pgAdmin = new pg.Pool({ connectionString: process.env.FACTORY_PG_URL });
      this.pgDatabase = `factory_${randomUUID().replaceAll('-', '')}`;
      await this.pgAdmin.query(`create database ${this.pgDatabase}`);
      const url = new URL(process.env.FACTORY_PG_URL);

      url.pathname = `/${this.pgDatabase}`; pgUrl = url.toString();
    }

    this.server = await this.process('src/store-server.ts', [], { MODEL_PORT: '0', MODEL_DB: resolve(this.directory, 'db'),
      ...(pgUrl ? { MODEL_PG_URL: pgUrl } : {}) }, true);
    // Readiness is a lifecycle event, not a race against cold WASM initialization.
    // The invoking bridge/command owns bootstrap supervision (including hangs).
    const port = await this.storeReady.get(this.server)!;

    this.url = `http://127.0.0.1:${port}`;

    try { await this.request('/calls', {}); }
    catch (error) { throw Error(`Store readiness probe failed: ${JSON.stringify({ error: errorDiagnostic(error), ...this.processDiagnostics.get(this.server)?.() })}`); }

    return this.snapshot();
  }
  async perform(operation: Operation, scenario?: unknown): Promise<Snapshot> {
    operationSchema.parse(operation);

    if (operation === 'reset') return this.reset(scenario);

    if (operation === 'close') { const state = this.directory ? await this.snapshot() : this.empty();

      await this.close();

      return state; }

    if (!this.directory) throw Error('reset required');

    if (operation !== 'snapshot') {
      const [op, id, arg] = operation === 'startParent' ? ['start', 'parent', JSON.stringify({ children: { A: this.scenario.A, B: this.scenario.B } })]
        : operation === 'runChildA' ? ['child', callId('parent', 'A'), '']
        : operation === 'runChildB' ? ['child', callId('parent', 'B'), '']
        : operation === 'deliverReturns' ? ['returns', 'parent', ''] : ['notify', 'parent', ''];

      if (this.scenario.mutation === 'missing-tools' && operation === 'startParent') {
        const parsed = JSON.parse(arg) as { children: { A: Scenario['A']; B: Scenario['B'] } };

        parsed.children.A.implement.omitTools = true;
        await this.job(op, id, JSON.stringify(parsed));
      } else await this.job(op, id, arg);
    }

    return this.snapshot();
  }
  private job(op: string, id: string, arg: string) {
    return this.process('src/factory/job.ts', [op, id, arg], { MODEL_URL: this.url, FACTORY_SINK: this.sinkUrl, FACTORY_MUTATION: this.scenario.mutation });
  }
  private empty(): Snapshot { return { admittedChildIds: [], terminalChildIds: [], terminalChildren: [], parentPaused: false, parentFinished: false, retainedResultIds: [], consumedResultIds: [], notificationEffectCount: 0, notificationAttempts: 0 }; }
  async snapshot(): Promise<Snapshot> {
    const rows = z.array(rowSchema).parse(await this.request('/calls', {}));
    const parentSchema = z.object({ run: z.object({ status: z.string() }) }).nullish();
    const parent = parentSchema.parse(await this.execution('parent'));
    const events = z.array(z.object({ event: z.object({ type: z.string(), stepId: z.string().optional() }).passthrough() })).parse(await this.request('/store', { method: 'readEvents', args: [{ runId: 'parent' }] })).map(row => row.event);
    const completed = new Set(events.filter(event => event.type === 'STEP_FINISHED').map(event => event.stepId));
    const retained = rows.filter(row => row.outcome !== null);
    // Native runtime completion and application retention are independent observations.
    const terminalChildren: Snapshot['terminalChildren'] = [];

    for (const row of rows) {
      const child = parentSchema.parse(await this.execution(row.id));

      if (child?.run.status === 'finished' || child?.run.status === 'errored') {
        terminalChildren.push({ id: row.call_key, status: child.run.status === 'finished' ? 'ok' : 'failed' });
      }
    }

    terminalChildren.sort((a, b) => a.id.localeCompare(b.id));
    const snapshot: Snapshot = {
      admittedChildIds: rows.map(row => row.call_key).sort(), terminalChildIds: terminalChildren.map(child => child.id),
      terminalChildren,
      parentPaused: parent?.run.status === 'paused', parentFinished: parent?.run.status === 'finished',
      retainedResultIds: retained.map(row => row.call_key).sort(),
      consumedResultIds: rows.filter(row => completed.has(`call:${row.call_key}:result`)).map(row => row.call_key).sort(),
      notificationEffectCount: this.effects.size, notificationAttempts: this.attempts,
    };

    await writeFile(resolve(this.directory, 'snapshot.json'), JSON.stringify(snapshot, null, 2));

    return snapshot;
  }
  async facts() {
    const runs = z.array(z.object({ runId: z.string() }).passthrough()).parse(await this.request('/store', { method: 'listRuns', args: [{ limit: 100 }] }));
    const histories: Record<string, unknown> = {};

    for (const run of runs) histories[run.runId] = await this.request('/store', { method: 'readEvents', args: [{ runId: run.runId }] });

    return { audit: this.audit, logs: this.logs, histories, effects: [...this.effects.entries()], snapshot: await this.snapshot() };
  }
  async close() {
    if (this.directory && this.server?.exitCode === null) {
      try { await writeFile(resolve(this.directory, 'facts.json'), JSON.stringify(await this.facts(), null, 2)); } catch {}
    }

    if (this.server && this.server.exitCode === null) {
      const exited = once(this.server, 'exit');

      this.server.kill('SIGTERM');
      const timer = setTimeout(() => this.server?.kill('SIGKILL'), 5000);

      await exited; clearTimeout(timer);
    }

    this.server = undefined;

    if (this.pgAdmin) {
      if (this.pgDatabase) await this.pgAdmin.query(`drop database if exists ${this.pgDatabase} with (force)`);

      await this.pgAdmin.end(); this.pgAdmin = undefined; this.pgDatabase = undefined;
    }

    if (this.sink) await new Promise<void>(done => { this.sink!.close(() => done()); this.sink!.closeAllConnections(); });

    this.sink = undefined;

    // Native histories/audit/process records are the retained evidence. The owned
    // disposable PGlite files are not needed after the server has fully exited.
    if (this.directory) {
      if (!this.evidence) await rm(this.directory, { recursive: true, force: true });
      else await rm(resolve(this.directory, 'db'), { recursive: true, force: true });
    }

    this.directory = '';
  }
}
