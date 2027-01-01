import { defineAgent } from '@tanstack/ai';
import { definePlugin } from '@tanstack/ai-harness';
import { z } from 'zod';
import { outcomeSchema, roleSchema, type Evidence, type Role, type Transport } from './opencode.js';

export const PLUGIN_NAME = 'development-pilot/opencode';
export const AGENT_NAME = 'opencode-turn';
export const turnInput = z.object({ role: roleSchema, phase: z.enum(['main', 'interview']), prompt: z.string() });

/** A new session closure per setup; role is trusted thread configuration, never caller input. */
export function openCodePlugin(options: {
  threads: Readonly<Record<string, Role>>; cwd: string; timeoutMs: number;
  signal: AbortSignal; transport: Transport; evidence: Evidence;
  sessions: Partial<Record<Role, string>>;
}) {
  return definePlugin({
    name: PLUGIN_NAME, lifetime: 'session',
    setup: ctx => {
      const role = options.threads[ctx.session.threadId];

      if (!role) throw Error('Unbound OpenCode thread');

      const state = ctx.state<{ role: Role; turns: number; sessionId: string | null }>({ role, turns: 0, sessionId: null });
      const agent = defineAgent({
        name: AGENT_NAME, description: 'Direct bounded CLI turn; never calls chat or delegates', inputSchema: turnInput,
        run: async run => {
          const input = turnInput.parse(run.input);

          if (input.role !== role || (await state.get()).role !== role) throw Error('Role does not match bound thread');

          await state.update(previous => ({ ...previous, turns: previous.turns + 1 }));
          const original = (await state.get()).sessionId ?? options.sessions[role];
          let observed: string | undefined;
          const signal = AbortSignal.any([run.abortSignal ?? new AbortController().signal,
            input.phase === 'main' ? options.signal : new AbortController().signal]);
          let text: string;

          try {
            text = await options.transport({ ...input, role, cwd: options.cwd, timeoutMs: options.timeoutMs,
              signal, sessionId: original ?? undefined,
              onSession: id => {
                if (!id || (original && original !== id) || (observed && observed !== id)) throw Error('Original session changed');

                if (Object.entries(options.sessions).some(([other, existing]) => other !== role && existing === id)) throw Error('Roles must have independent original sessions');

                observed = id;
                options.sessions[role] = id;
              },
            });
          } finally {
            // Preserve observed original identity even if the CLI fails after emitting it.
            if (observed) await state.update(previous => ({ ...previous, sessionId: observed! }));
          }

          if (!observed) throw Error('Missing fresh session evidence');

          await options.evidence(`${role}-${input.phase}-response`, { text, sessionId: (await state.get()).sessionId, turns: (await state.get()).turns });

          if (input.phase === 'interview') return { interview: text };

          const outcome = outcomeSchema.parse(JSON.parse(text));

          if (role === 'implementer' && outcome.status !== 'implemented') throw Error('Invalid implementer outcome');

          if (role === 'reviewer' && outcome.status === 'implemented') throw Error('Invalid reviewer outcome');

          return outcome;
        },
      });

      return { agents: [agent] };
    },
  });
}
