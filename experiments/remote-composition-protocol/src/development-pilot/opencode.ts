import { z } from 'zod';
import { runProcess } from './process.js';
import { childEnvironment, isolatedHome } from './environment.js';
import { profile } from './roles.js';

export const roleSchema = z.enum(['implementer', 'reviewer']);
export type Role = z.infer<typeof roleSchema>;
export const outcomeSchema = z.object({
  status: z.enum(['implemented', 'approved', 'changes_requested']),
  summary: z.string().min(1).max(8000),
}).strict();
export type Outcome = z.infer<typeof outcomeSchema>;
export type Turn = {
  role: Role; phase: 'main' | 'interview'; prompt: string; cwd: string;
  sessionId?: string; signal: AbortSignal; timeoutMs: number;
  onSession: (id: string) => void;
};
export type Transport = (turn: Turn) => Promise<string>;
export type Evidence = (name: string, value: unknown) => Promise<void>;
export const MODELS = Object.freeze({ implementer: 'openai/gpt-6.1-sol', reviewer: 'openai/gpt-6.3-astra' });

const eventSchema = z.object({
  type: z.string(), sessionID: z.string().min(1).optional(),
  part: z.object({ text: z.string().optional() }).passthrough().optional(),
}).passthrough();

/** Pinned CLI protocol proposal; availability and live compatibility are unverified. */
export function openCodeTransport(evidence: Evidence, execute: typeof runProcess = runProcess): Transport {
  const homes = new Map<string, Promise<string>>();

  return async turn => {
    const key = `${turn.cwd}:${turn.role}`;

    if (!homes.has(key)) homes.set(key, isolatedHome(turn.cwd, turn.role));

    const home = await homes.get(key)!;
    const args = ['run', '--format', 'json', '--model', MODELS[turn.role], '--pure', '--agent', turn.role];

    if (turn.sessionId) args.push('--session', turn.sessionId);

    args.push(turn.prompt);
    const permission = {
      '*': 'deny', read: 'allow', glob: 'allow', grep: 'allow',
      edit: turn.role === 'implementer' && turn.phase === 'main' ? 'allow' : 'deny',
    };
    let pending = '', seen: string | undefined;

    const noteSession = (id: string) => {
      if ((turn.sessionId && turn.sessionId !== id) || (seen && seen !== id)) throw Error('OpenCode session changed');

      seen = id;
      turn.onSession(id);
    };

    const observe = (chunk: string) => {
      pending += chunk;
      const lines = pending.split('\n');

      pending = lines.pop() ?? '';

      for (const line of lines.filter(line => line.trim())) {
        const event = eventSchema.parse(JSON.parse(line));

        if (event.sessionID) noteSession(event.sessionID);
      }
    };

    const result = await execute('opencode', args, {
      cwd: turn.cwd, timeoutMs: turn.timeoutMs, signal: turn.signal, onStdout: observe,
      env: { ...childEnvironment(home), OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission, agent: { [turn.role]: profile(turn.role) } }) },
    });

    await evidence(`${turn.role}-${turn.phase}-cli`, result);
    let text = '', protocolError = false;

    for (const line of result.stdout.split('\n').filter(line => line.trim())) {
      const parsed = eventSchema.safeParse(JSON.parse(line));

      if (!parsed.success) { protocolError = true; continue; }

      const event = parsed.data;

      if (event.sessionID) noteSession(event.sessionID);

      if (event.type === 'text') text += event.part?.text ?? '';

      if (event.type === 'error') protocolError = true;
    }

    // A resume argument is not evidence. Each subprocess must emit its own session ID.
    if (result.code !== 0 || protocolError || !seen || !text.trim()) throw Error('OpenCode turn failed; missing fresh session evidence or invalid CLI result');

    return text;
  };
}
