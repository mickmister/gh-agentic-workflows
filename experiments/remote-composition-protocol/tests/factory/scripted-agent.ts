import { z } from 'zod';
import { TransientAgentError, toolArgs, type AgentAdapter, type AgentInit, type AgentScript, type AgentHost, type Audit, type Tools } from '../../src/factory/api.js';

/** Fixture behavior is configured here, outside the reusable phase/adapter contract. */
export class ScriptedAgent implements AgentAdapter {
  constructor(private script: AgentScript, private audit: Audit) {}
  async run<O, I>(init: AgentInit<O, I>): Promise<O> {
    await this.audit({ kind: 'agent-init', occurrence: init.occurrence, session: init.session,
      input: init.input, prompt: init.prompt, skills: init.skills, outputSchema: z.toJSONSchema(init.output),
      capabilities: init.capabilities, attempt: init.attempt });

    if (init.attempt <= this.script.transientFailures) throw new TransientAgentError('known transient fixture failure');

    for (const call of this.script.calls) {
      if (!init.capabilities.includes(call.name as keyof Tools)) throw Error('Missing or forbidden tool injection');

      if (call.name !== 'evidence_read') throw Error('Unknown tool');

      await init.tools.evidence_read(toolArgs.parse(call.args));
    }

    return init.output.parse(this.script.output);
  }
}

export function scriptedHost(script: AgentScript, audit: Audit): AgentHost {
  const capabilities: readonly (keyof Tools)[] = script.omitTools ? [] : ['evidence_read'];

  return { adapter: new ScriptedAgent(script, audit), audit, capabilities, allowed: script.forbidTools ? [] : capabilities };
}
