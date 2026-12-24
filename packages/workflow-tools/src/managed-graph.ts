import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

// Spec Kit executes; this validator only narrows the admitted read-only interface.
export function validateManagedGraph(text: string, workflow: string, adapter: string, resources: string[]) {
  const graph = parseYaml(text);

  if (graph?.schema_version !== '1.0' || graph.workflow?.id !== workflow || !graph.inputs?.execution || !graph.inputs?.model || !Array.isArray(graph.steps)) throw Error('Managed native interface mismatch');

  if (adapter === 'native-read') {
    const step = z.strictObject({ id: z.string().regex(/^[a-zA-Z][\w-]*$/), type: z.literal('workflow'), workflow: z.literal('agent-invocation'),
      input: z.strictObject({ execution_ref: z.literal('{{ inputs.execution }}'), invocation_key: z.string().min(1), logical_generation: z.string().min(1), harness: z.literal('pi'),
        model: z.literal('{{ inputs.model }}'), prompt_ref: z.string(), tool_policy_ref: z.string(), payload: z.string().optional(), session_ref: z.string().optional(), result_schema_ref: z.string().optional() }) });
    const steps = z.array(step).min(1).parse(graph.steps);

    if (workflow === 'plan-review' && (graph.inputs.packet?.type !== 'string' || graph.inputs.packet.required !== true)) throw Error('Plan review requires immutable packet string input');

    const previous = new Set<string>(), keys = new Set<string>();

    const payload = (value: string) => {
      // Deliberately not an expression evaluator: only scalar inputs and earlier
      // authored result/text projections may appear, including in literal prose.
      const rest = value.replace(/{{\s*([^{}]+?)\s*}}/g, (_match, expression: string) => {
        const input = /^inputs\.([a-zA-Z][\w-]*)$/.exec(expression.trim());

        if (input && !['execution', 'model'].includes(input[1]) && graph.inputs[input[1]]?.type === 'string'
          && (workflow !== 'plan-review' || input[1] === 'packet')) return '';

        const prior = /^steps\.([a-zA-Z][\w-]*)\.output\.(result|text)$/.exec(expression.trim());

        if (prior && previous.has(prior[1])) return '';

        throw Error('Managed payload requires a declared string input or backward result/text reference');
      });

      if (rest.includes('{{') || rest.includes('}}')) throw Error('Malformed managed expression');
    };

    for (const item of steps) {
      if (previous.has(item.id) || keys.has(item.input.invocation_key)) throw Error('Duplicate managed invocation');

      if (item.input.session_ref !== undefined && item.input.session_ref !== '' && ![...previous].some(id => item.input.session_ref === `{{ steps.${id}.output.session-ref }}`)) throw Error('Managed session must reference an earlier admitted invocation');

      if (workflow === 'plan-review' && item.input.session_ref) throw Error('Plan review roles require distinct sessions');

      payload(item.input.payload ?? '');
      for (const value of [item.input.invocation_key, item.input.logical_generation]) if (/[{}]/.test(value)) throw Error('Managed identity must be literal');
      for (const ref of [item.input.prompt_ref, item.input.tool_policy_ref, item.input.result_schema_ref].filter(Boolean))
        if (!resources.includes(ref!)) throw Error('Managed graph references resource outside admitted closure');
      previous.add(item.id); keys.add(item.input.invocation_key);
    }

    if (workflow === 'plan-review' && (steps.length !== 3 || steps.map(item => item.id).join(',') !== 'critique,reconcile,final')) throw Error('Plan review requires critique, reconcile and final roles');
  }

  return graph;
}
