import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateRemoteDraft } from '../../workflow-runtime/src/remote-draft-validation.ts';

const definition = 'agent-workflows/authored/reader/workflow.yml';
const prompt = 'agent-workflows/authored/reader/prompt.md';
const policy = 'agent-workflows/authored/reader/policy.json';
const graph = `schema_version: '1.0'
workflow: {id: reader, name: Reader, version: 0.1.0}
inputs:
  execution: {type: string}
  model: {type: string}
steps:
- id: read
  type: workflow
  workflow: agent-invocation
  input:
    execution_ref: '{{ inputs.execution }}'
    invocation_key: read
    logical_generation: one
    harness: pi
    model: '{{ inputs.model }}'
    prompt_ref: ${prompt}
    tool_policy_ref: ${policy}
`;

test('pinned adapter checks every referenced schema with execution strictness', async () => {
  const first = 'agent-workflows/authored/reader/first.json';
  const second = 'agent-workflows/authored/reader/second.json';
  const text = graph + `    result_schema_ref: ${first}\n` + graph.slice(graph.indexOf('- id: read')).replace('- id: read', '- id: second').replace('invocation_key: read', 'invocation_key: second') + `    result_schema_ref: ${second}\n`;
  const files = [{ path: definition, text }, { path: prompt, text: 'Read only.' }, { path: policy, text: '{"role":"reader","allowed":[]}' },
    { path: first, text: '{"type":"object"}' }, { path: second, text: '{"type":"object"}' }];
  const signal = AbortSignal.timeout(30000);

  await validateRemoteDraft({ definition, files }, signal);

  for (const invalid of ['this is not JSON', '{"type":"invalid"}', '{"unknownKeyword":true}']) {
    files[4].text = invalid;
    await assert.rejects(validateRemoteDraft({ definition, files }, signal), /Invalid managed result schema/);
  }

  files.pop();
  await assert.rejects(validateRemoteDraft({ definition, files }, signal), /Missing managed result schema/);
});

test('pinned validation API succeeds before diagnostic-specific invalid native checks', async () => {
  const files = [{ path: definition, text: graph }, { path: prompt, text: 'Read only.' }, { path: policy, text: '{"role":"reader","allowed":[]}' }];
  const signal = AbortSignal.timeout(15000);

  await validateRemoteDraft({ definition, files }, signal);
  const invalid = (text: string) => ({ definition, files: files.map(file => file.path === definition ? { ...file, text } : file) });

  await assert.rejects(validateRemoteDraft(invalid(graph.replace('    invocation_key: read', '    unsupported_native_input: read')), signal),
    /Pinned Spec Kit invalid-native: Undeclared inputs for workflow 'agent-invocation': \['unsupported_native_input'\]/);
  await assert.rejects(validateRemoteDraft(invalid(graph.replace('    invocation_key: read\n', '')), signal),
    /Pinned Spec Kit invalid-native: Required input 'invocation_key' not provided/);
  await assert.rejects(validateRemoteDraft(invalid(graph.replace('type: string', 'type: invalid-type')), signal),
    /Pinned Spec Kit invalid-native: Input 'execution' has invalid type 'invalid-type'/);
  await assert.rejects(validateRemoteDraft({ definition, files: files.slice(1) }, signal),
    /Pinned Spec Kit missing-definition: Native definition is missing/);
});
