import { z } from 'zod';
import { definitions, invoke, failure, type ContextFactory, type ToolName } from './definitions.ts';

export function createPiTools(contextFor: ContextFactory, allowed: readonly ToolName[]) {
  const lifetime = new AbortController();
  const tools = definitions.filter(definition => allowed.includes(definition.name)).map(definition => ({
    name: definition.name, label: definition.agent!.title!, description: definition.agent!.description,
    parameters: z.toJSONSchema(definition.args![0], { io: 'input' }), outputSchema: z.toJSONSchema(definition.returns!),
    replay: definition.agent!.safety === 'read' ? 'safe' as const : 'never' as const,
    executionMode: 'sequential' as const,
    async execute(callId: string, raw: unknown, signal?: AbortSignal) {
      const combined = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;

      try {
        const result = await invoke(await contextFor(callId, combined), definition.name, raw);

        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: result, details: {}, isError: false };
      } catch (error) { return { ...failure(error), details: {} }; }
    },
  }));

  return { tools, dispose: () => lifetime.abort() };
}
