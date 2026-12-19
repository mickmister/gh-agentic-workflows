import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
// Native execution interfaces, NOT arbitrary Actions YAML. Spec Kit remains the
// validator/executor. This ceiling additionally constrains read-only graphs.
export function validateManagedGraph(text: string, workflow: string, adapter: string, resources: string[]) {
  const graph = parseYaml(text);
  if (graph?.schema_version !== '1.0' || graph.workflow?.id !== workflow || !graph.inputs?.execution || !graph.inputs?.model || !Array.isArray(graph.steps)) throw Error('Managed native interface mismatch');
  if (adapter === 'native-read') {
    const step = z.strictObject({ id: z.string().min(1), type: z.literal('workflow'), workflow: z.literal('agent-invocation'),
      input: z.strictObject({ execution_ref: z.literal('{{ inputs.execution }}'), invocation_key: z.string().min(1), logical_generation: z.string().min(1), harness: z.literal('pi'),
        model: z.literal('{{ inputs.model }}'), prompt_ref: z.string(), tool_policy_ref: z.string(), payload: z.string().optional(), session_ref: z.string().optional(), result_schema_ref: z.string().optional() }) });
    const steps = z.array(step).min(1).parse(graph.steps);
    const previous = new Set<string>();
    for (const item of steps) {
      if (item.input.session_ref !== undefined && item.input.session_ref !== '' && ![...previous].some(id => item.input.session_ref === `{{ steps.${id}.output.session-ref }}`)) throw Error('Managed session must reference an earlier admitted invocation');
      previous.add(item.id);
    }
    for (const item of steps) for (const ref of [item.input.prompt_ref, item.input.tool_policy_ref, item.input.result_schema_ref].filter(Boolean))
      if (!resources.includes(ref!)) throw Error('Managed graph references resource outside admitted closure');
  }
  return graph;
}
