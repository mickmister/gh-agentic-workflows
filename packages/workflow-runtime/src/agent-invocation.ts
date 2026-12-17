import { mkdir, readFile, writeFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv } from 'ajv';
import { configurePi, verifyNative } from './pi.ts';
import { writeLaunchConfig } from './launch-config.ts';
import { NativeCapture } from './native-capture.ts';
import { serveTools, type ToolCall } from './tools.ts';
import { agentTurnProcess } from './agent-turn-process.ts';
import { NativeFailure, retainNativeFailure } from './native-failure.ts';
import { invoke, type Invocation } from '../../workflow-tools/src/definitions.ts';
import { AgentInvocationService, bytesDigest, type AgentTurnHost, type Turn } from '../../workflow-tools/src/agent-invocation.ts';

/** Bind exactly one native parent. Ordinary workers never receive this socket/token. */
export async function serveAgentInvocation(socket: string, service: AgentInvocationService,
  binding: { actor: string; execution: string; owner: string; fence: number; signal: AbortSignal },
  authorize: Invocation['authorize']) {
  return serveTools(socket, { async call(call, channelSignal) {
    const signal = channelSignal ? AbortSignal.any([binding.signal, channelSignal]) : binding.signal;
    return invoke({ actor: binding.actor, callId: call.callId, signal,
      nativeWorkflow: { execution: binding.execution }, authorize,
      services: { agent_invoke: input => service.invoke(input, { ...binding, signal }) },
    }, call.name, call.args);
  } }, { names: ['agent_invoke'] });
}

function rows(text: string) {
  if (!text.endsWith('\n')) throw new Error('Incomplete native session');
  return text.trimEnd().split('\n').map(line => JSON.parse(line));
}
export function verifyAgentTurn(text: string, prior: string | undefined, model: string, nativeId?: string) {
  if (prior && !text.startsWith(prior)) throw new Error('Changed native prefix');
  const all = rows(text), header = all[0];
  if (header?.type !== 'session' || all.filter(row => row.type === 'session').length !== 1 || !/^[a-f0-9-]{36}$/.test(header.id) || nativeId && header.id !== nativeId) throw new Error('Native session identity mismatch');
  const delta = prior ? rows(text.slice(prior.length)) : all.slice(1);
  if (delta.filter(row => row.type === 'message' && row.message?.role === 'user').length !== 1) throw new Error('Expected one current user turn');
  verifyNative(delta.map(row => JSON.stringify(row)));
  const messages = delta.filter(row => row.type === 'message' && row.message?.role === 'assistant').map(row => row.message);
  if (messages.some(message => message.model !== model)) throw new Error('Current turn model mismatch');
  const last = messages.at(-1);
  const result = last.content.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('\n');
  if (!result.trim()) throw new Error('Empty current turn'); // Inline byte budgeting belongs to durable settlement.
  return { nativeId: header.id as string, text: result as string };
}

/** Host-supplied ceiling/factory never derives permissions from a role or invocation key.
 * No worker delegation surface; existing workspace extension exposes workspace_operation only. */
export function piAgentTurnHost(options: { root: string; outputBytes: number; resource: AgentTurnHost['resource'];
  process?: typeof agentTurnProcess; // Trusted deterministic subprocess seam; never graph/worker input.
  tools(policy: Parameters<AgentTurnHost['run']>[0]['policy']): Promise<{ call(call: ToolCall, signal: AbortSignal): Promise<unknown> }> }): AgentTurnHost {
  const directory = (origin: string) => {
    if (!/^[a-f0-9]{64}$/.test(origin)) throw new Error('Invalid session origin');
    return join(options.root, origin);
  };
  return {
    harness: 'pi',
    resource: options.resource,
    async preflight(input) {
      if (input.harness !== 'pi') throw new Error('Unsupported agent harness: ' + input.harness);
      if (input.deadline - Date.now() > 2147470000) throw new Error('Unsupported parent deadline: exceeds native transport timer envelope');
      if (input.schema) new Ajv({ strict: true, allErrors: true }).compile(JSON.parse(input.schema.text));
    },
    async prior(origin, head) {
      const file = join(directory(origin), 'session.jsonl'), info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 2048000 || info.size !== head.bytes) throw new Error('Invalid native session file');
      const text = await readFile(file, 'utf8');
      if (bytesDigest(text) !== head.prefixDigest || rows(text)[0]?.id !== head.nativeId) throw new Error('Corrupt native session');
      verifyNative(text.trimEnd().split('\n'));
      return text;
    },
    async run(input) {
      if (input.harness && input.harness !== 'pi') throw new Error('Unsupported agent harness: ' + input.harness);
      await input.authorize();
      if (input.deadline - Date.now() > 2147470000) throw new Error('Unsupported parent deadline: exceeds native transport timer envelope');
      const validator = input.schema ? new Ajv({ strict: true, allErrors: true }).compile(JSON.parse(input.schema.text)) : undefined;
      const dir = directory(input.origin);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      try {
      const file = join(dir, 'session.jsonl');
      if (!input.prior) {
        try { await lstat(file); throw new Error('Unexpected existing native session'); } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
      }
      await configurePi(dir, { setEnvironment: false, model: input.model });
      const tools = await options.tools(input.policy);
      const lifetime = new AbortController();
      const signal = AbortSignal.any([input.signal, lifetime.signal]);
      const deadline = setTimeout(() => lifetime.abort(new Error('Parent deadline')), Math.max(0, input.deadline - Date.now()));
      const server = await serveTools(join(dir, 'tools.sock'), { async call(call, channel) {
        const toolSignal = channel ? AbortSignal.any([signal, channel]) : signal;
        toolSignal.throwIfAborted(); await input.authorize(); toolSignal.throwIfAborted();
        return tools.call(call, toolSignal);
      } }, { names: ['workspace_operation'] });
      const canceled = () => server.cancel(signal.reason);
      signal.addEventListener('abort', canceled, { once: true });
      if (signal.aborted) canceled();
      let checking = false;
      const fenceMonitor = setInterval(() => {
        if (checking || signal.aborted) return;
        checking = true;
        void input.authorize().catch(error => lifetime.abort(error)).finally(() => checking = false);
      }, 50);
      let primary: unknown;
      const secondary: unknown[] = [];
      const capture = new NativeCapture(dir);
      try {
      const env: NodeJS.ProcessEnv = { HOME: dir, PI_CODING_AGENT_DIR: join(dir, 'pi'), WORKSPACE_AGENT_ROLE: 'worker',
        WORKFLOW_TOOL_SOCKET: server.socket, WORKFLOW_TOOL_TOKEN: server.token,
        WORKFLOW_LAUNCH_CONFIG: await writeLaunchConfig(dir, fileURLToPath(new URL('./agent-tool-extension.ts', import.meta.url))) };
      for (const key of ['PATH', 'INFERENCE_BASE_URL', 'INFERENCE_API_KEY', 'CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET', 'WORKFLOW_MODEL_METADATA']) if (process.env[key]) env[key] = process.env[key];
        // Canonical proof/results come from session.jsonl below. Text print
        // avoids counting JSON delta-event framing as useful agent output.
        const output = await (options.process ?? agentTurnProcess)([fileURLToPath(new URL('./pi-launch.ts', import.meta.url)), '--mode', 'text', '--print', '--session', file,
          ...(input.prior ? ['--resume'] : []), '--model', input.model], { cwd: dir, env, deadline: input.deadline,
          bytes: options.outputBytes, signal, prompt: input.payload ? input.prompt.text + '\n\nAuthored payload (JSON string):\n' + JSON.stringify(input.payload) : input.prompt.text });
        await writeFile(join(dir, 'capture.json'), JSON.stringify(output), { mode: 0o600 });
        try { await capture.collect(); await capture.finish(); }
        catch (error) { throw new NativeFailure('capture', undefined, String(error).slice(0, 24000)); }
        if ((await lstat(file)).size > 2048000) throw new Error('Native session byte bound');
        const prefix = await readFile(file, 'utf8');
        const turn = verifyAgentTurn(prefix, input.prior, input.model, input.nativeId);
        let result: Turn['result'] = null;
        let validation: Turn['validation'] = validator ? 'valid' : 'not-requested', validation_error = '';
        if (validator) {
          try {
            result = JSON.parse(turn.text);
            if (!validator(result)) throw new Error('Declared result schema rejected native output: ' + JSON.stringify(validator.errors));
          } catch (error) { validation = 'invalid'; validation_error = String(error).slice(0, 2000); }
        }
        return { ...turn, prefix, result, validation, validation_error };
      } catch (error) {
        primary = error;
        // Collect partial session facts even when the process never returns.
        try { await capture.collect(); await capture.finish(); } catch (failure) { secondary.push(new NativeFailure('capture', undefined, String(failure).slice(0, 24000))); }
        throw await retainNativeFailure(dir, input.origin, primary, secondary);
      } finally {
        lifetime.abort(new Error('Agent turn closed')); server.cancel(lifetime.signal.reason);
        clearInterval(fenceMonitor); clearTimeout(deadline); signal.removeEventListener('abort', canceled);
        try { await server.quiesce(AbortSignal.timeout(1000)); }
        catch (error) {
          server.disconnect();
          try { await server.close(); } catch (failure) { secondary.push(new NativeFailure('cleanup', undefined, String(failure).slice(0, 24000))); }
          // Unresolved effects stay authoritative; the original cause remains
          // primary in private evidence, never replaced by cleanup prose.
          secondary.push(new NativeFailure('unresolved-effects', undefined, String(error).slice(0, 24000)));
          const retained = await retainNativeFailure(dir, input.origin, primary ?? new NativeFailure('unresolved-effects'), secondary);
          // oxlint-disable-next-line no-unsafe-finally -- unresolved effects must override success and keep the session fenced.
          throw new NativeFailure('unresolved-effects', retained.evidenceRef);
        }
        server.disconnect();
        try { await server.close(); } catch (error) {
          secondary.push(new NativeFailure('cleanup', undefined, String(error).slice(0, 24000)));
          // oxlint-disable-next-line no-unsafe-finally -- cleanup failure cannot imply a completed native turn.
          throw await retainNativeFailure(dir, input.origin, primary ?? new NativeFailure('cleanup'), secondary);
        }
      }
      } catch (error) {
        if (error instanceof NativeFailure && error.evidenceRef) throw error;
        try { throw await retainNativeFailure(dir, input.origin, error); }
        catch (failure) {
          if (failure instanceof NativeFailure) throw failure;
          throw new NativeFailure('host'); // Retention unavailable: never claim a reference.
        }
      }
    },
  };
}
