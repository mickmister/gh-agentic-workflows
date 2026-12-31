import { spawn } from 'node:child_process';
import { toolDefinition } from '@tanstack/ai';
import { createSdkMcpServer, type Options, type SpawnOptions, type SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { z as sdkZod } from 'zod/v3';

const schema = z.strictObject({ phase: z.enum(['main', 'resume']), marker: z.string().min(1).max(200) });

export type SdkStage = 'started' | 'session' | 'rejected' | 'receipt-pending' | 'sealed' | 'failed';

/** One trusted operation per query; native SDK tool callbacks carry no authority. */
export class SdkBoundary {
  session?: string;
  sealed = 0;
  private active?: { id: string; phase: 'main' | 'resume'; session?: string; pending: boolean };
  constructor(readonly role: 'author', private marker: string, private emit: (stage: SdkStage) => void) {}
  begin(id: string, phase: 'main' | 'resume') {
    if (this.active || (phase === 'resume' && !this.session)) throw Error('Invalid admission');

    this.active = { id, phase, pending: false };
    this.emit('started');
  }
  observe(id: string, session: string) {
    if (!this.active || this.active.id !== id || !session || (this.session && session !== this.session)
      || (this.active.session && this.active.session !== session)) throw Error('Session rejected');

    this.active.session = session;
    this.emit('session');
  }
  submit(id: string, role: string, input: unknown) {
    const parsed = schema.safeParse(input);
    const active = this.active;

    if (!parsed.success || !active || active.id !== id || role !== this.role || !active.session || active.pending
      || parsed.data.phase !== active.phase || parsed.data.marker !== this.marker) {
      this.emit('rejected');

      throw Error('Submission rejected');
    }

    active.pending = true;
    this.emit('receipt-pending');

    return { accepted: true };
  }
  finish(id: string, session: string, success: boolean, response: string) {
    const active = this.active;

    this.active = undefined;

    if (!active || active.id !== id || !active.pending || !success || response !== 'PROBE_OK'
      || session !== active.session || (this.session && this.session !== session)) {
      this.emit('failed');

      throw Error('Unsealed turn');
    }

    this.session = session;
    this.sealed++;
    this.emit('sealed');
  }
}

export function sdkTools(boundary: SdkBoundary, operationId: string) {
  const native = toolDefinition({ name: 'submit_author', description: 'Submit the admitted phase and supplied marker.', inputSchema: z.toJSONSchema(schema) })
    .server<{ operationId: string; role: string }>((args, ctx) => boundary.submit(ctx.context.operationId, ctx.context.role, args));

  const server = createSdkMcpServer({ name: 'qualification', tools: [] });

  // Public MCP registration accepts the full strict object, unlike SDK tool(shape).
  // Narrow only the registration signature to avoid cross-Zod recursive type expansion.
  // Runtime registration and strict parsing still use the public MCP API.
  const register = server.instance.registerTool.bind(server.instance) as unknown as
    (name: string, config: { description: string; inputSchema: sdkZod.ZodTypeAny },
      callback: (args: unknown) => Promise<{ isError?: boolean; content: { type: 'text'; text: string }[] }>) => unknown;

  register('submit_author', { description: native.description, inputSchema: sdkZod.object({ phase: sdkZod.enum(['main', 'resume']), marker: sdkZod.string().min(1).max(200) }).strict() }, async (args: unknown) => {
      try {
        await native.execute!(schema.parse(args), { context: { operationId, role: boundary.role } } as never);

        return { content: [{ type: 'text', text: 'accepted' }] };
      } catch {
        return { isError: true, content: [{ type: 'text', text: 'rejected' }] };
      }
    });

  return server;
}

export function isolatedSdkRuntime(options: Options, start: (launch: SpawnOptions) => SpawnedProcess = launch =>
  spawn(launch.command, launch.args, { cwd: launch.cwd, env: launch.env, signal: launch.signal, stdio: ['pipe', 'pipe', 'ignore'] })) {
  // Never share this snapshot with query(): the SDK mutates its own env input.
  const nativeEnv = Object.freeze({ ...options.env });

  return { ...options, env: { ...nativeEnv }, spawnClaudeCodeProcess: (launch: SpawnOptions) => {
    if (launch.command !== options.pathToClaudeCodeExecutable || launch.args.some(arg => arg.includes(nativeEnv.CLAUDE_CODE_OAUTH_TOKEN!))) throw Error('Runtime rejected');

    return start({ ...launch, cwd: options.cwd, env: { ...nativeEnv } });
  } };
}

/** Runtime messages are untrusted JSON, regardless of SDK declarations. */
export async function consumeSdkTurn(stream: AsyncIterable<unknown>, boundary: SdkBoundary, id: string) {
  let result: { session: string; response: string } | undefined;
  let initialized = false;

  for await (const raw of stream) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Malformed message');

    const message = raw as Record<string, unknown>;

    if (result) throw Error('Message after result');

    if (message.type === 'system' && message.subtype === 'init') {
      if (initialized || typeof message.session_id !== 'string' || !message.session_id.trim()) throw Error('Malformed session');

      boundary.observe(id, message.session_id);
      initialized = true;
    }

    if (message.type === 'result') {
      if (!initialized || message.subtype !== 'success' || message.is_error !== false
        || typeof message.session_id !== 'string' || !message.session_id.trim()
        || typeof message.result !== 'string') throw Error('Malformed terminal');

      result = { session: message.session_id, response: message.result };
    }
  }

  if (!result) throw Error('Missing terminal');

  boundary.finish(id, result.session, true, result.response);
}

export function sdkOptions(env: NodeJS.ProcessEnv): Options {
  for (const key of ['HOME', 'CLAUDE_CONFIG_DIR', 'CLAUDE_SDK_CWD', 'CLAUDE_NATIVE_EXECUTABLE']) {
    if (!env[key]?.startsWith('/')) throw Error('Explicit absolute runtime paths required');
  }

  if (!env.PATH || !env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) throw Error('Explicit OAuth environment required');

  return { cwd: env.CLAUDE_SDK_CWD, pathToClaudeCodeExecutable: env.CLAUDE_NATIVE_EXECUTABLE,
    env: { HOME: env.HOME, PATH: env.PATH, CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR, CLAUDE_CODE_OAUTH_TOKEN: env.CLAUDE_CODE_OAUTH_TOKEN },
    tools: [], allowedTools: ['mcp__qualification__submit_author'], permissionMode: 'default',
    canUseTool: async () => ({ behavior: 'deny', message: 'Not admitted' }),
    settingSources: [], persistSession: true, maxTurns: 4, stderr: () => {} };
}
