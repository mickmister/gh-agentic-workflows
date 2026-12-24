import { z } from 'zod';
import { path, name, repository, commit } from '../../workflow-tools/src/contracts.ts';
import { sourceSubmission } from '../../workflow-tools/src/source-submission.ts';
import { agentResultInput, agentResultDescription } from '../../workflow-tools/src/agent-result.ts';
import type { ToolCall } from './tools.ts';

const window = { offset: z.number().int().nonnegative().safe().optional(), length: z.number().int().positive().safe().optional() };
const member = { member: name };
const localMember = { member: name.optional() };
const operations = {
  list: { description: 'List tracked source paths in the assigned member.', schema: z.strictObject(localMember) },
  read: { description: 'Read an assigned source file. offset/length page complete text in characters; follow nextOffset until complete.', schema: z.strictObject({ ...localMember, path, ...window }) },
  write: { description: 'Replace an assigned source file with text. Does not commit or submit. Deployment/control edits are denied.', schema: z.strictObject({ ...localMember, path, text: z.string() }) },
  'git-status': { description: 'Inspect member working tree, tip and retained base/destination identities.', schema: z.strictObject(member) },
  'git-commit': { description: 'Commit all admitted source changes in a member. Returns tip; commit is not submission, check, review or delivery.', schema: z.strictObject({ ...member, message: z.string().min(1) }) },
  'git-submit': { description: 'Submit exact Git member refs as one sourceSubmission bundle. Include every assigned member with repository, retained base, tip and optional destinationBase. Never replace a bundle with prose.', schema: sourceSubmission },
  'git-history': { description: 'During implementer integration only, inspect original and destination patch histories. Page each complete stream with offset/length in characters.', schema: z.strictObject({ ...member, ...window }) },
  'git-log': { description: 'Inspect every submitted commit with parents and subject. Page the complete retained log with offset/length in characters.', schema: z.strictObject({ ...member, ...window }) },
  'git-show': { description: 'Inspect one exact commit within the submitted bundle, including merge parent diffs. Page with offset/length in characters.', schema: z.strictObject({ ...member, commit, ...window }) },
  'git-diff': { description: 'Inspect submitted base-to-tip and destination-to-tip diffs. Page each complete stream with offset/length in characters.', schema: z.strictObject({ ...member, ...window }) },
  'check-read': { description: 'Reviewer-only exact bundle/member/repository/candidate check evidence. Select optional command id; page complete stdout and stderr independently with offset/length in characters. Tool success is not methodology approval.', schema: z.strictObject({ ...member, bundle: z.string().regex(/^[a-f0-9]{64}$/), repository, candidate: commit, command: z.string().optional(), ...window }) },
};

export type WorkerOperation = keyof typeof operations;
export type WorkerTool = { name: string; description: string; parameters: Record<string, unknown> };

const json = (schema: z.ZodType) => { const { $schema: _, ...value } = z.toJSONSchema(schema);

  return value; };

export const discoveryTool: WorkerTool = { name: 'worker_discover', description: 'Inspect effective tools, exact schemas, skills and their content identities/origins. Read-only; available without source authority. Skills never grant permissions.', parameters: json(z.strictObject({})) };
export const resourceReadTool: WorkerTool = { name: 'read', description: 'Read only retained skill files, not arbitrary filesystem/source paths. Use absolute skill location or a relative reference resolved from its skill directory (base). offset/length page text in characters.', parameters: json(z.strictObject({ path: z.string(), base: z.string().optional(), ...window })) };
export const resultTool: WorkerTool = { name: 'agent_result_submit', description: agentResultDescription, parameters: agentResultInput };

export function workerCatalog(allowed: readonly WorkerOperation[], bundle = false): WorkerTool[] {
  return [discoveryTool, resourceReadTool, resultTool, ...allowed.map(operation => ({ name: `source_${operation.replaceAll('-', '_')}`, description: operations[operation].description,
    parameters: json(bundle && ['list', 'read', 'write'].includes(operation) ? (operations[operation].schema as z.ZodObject).extend(member) : operations[operation].schema) }))];
}

export function workspaceSchema(catalog: WorkerTool[]) {
  return { anyOf: [json(z.strictObject({ area: z.literal('help') })), ...catalog.filter(tool => tool.name.startsWith('source_')).map(tool => ({ type: 'object', additionalProperties: false, required: ['area', 'operation'], properties: { area: { const: 'source' }, operation: { const: tool.name.slice(7).replaceAll('_', '-') }, args: tool.parameters } }))] };
}

/** One adapter for both focused calls and legacy workspace_operation. Validation
 * occurs at the authenticated host, even when Pi validation is bypassed. */
export function workerDispatcher(allowed: readonly WorkerOperation[], mechanics: { call(call: ToolCall, signal: AbortSignal): Promise<unknown> }, bundle = false) {
  const catalog = workerCatalog(allowed, bundle);

  return { catalog, async call(call: ToolCall, signal: AbortSignal) {
    signal.throwIfAborted();

    if (call.name === 'worker_discover' || call.name === 'workspace_operation' && call.args.area === 'help') {
      z.strictObject(call.name === 'worker_discover' ? {} : { area: z.literal('help') }).parse(call.args);

        return { tools: catalog };
    }

    let operation: string, args: unknown;

    if (call.name === 'workspace_operation') {
      const input = z.strictObject({ area: z.literal('source'), operation: z.string(), args: z.unknown().optional() }).parse(call.args);

      operation = input.operation; args = input.args ?? {};
    } else { operation = call.name.startsWith('source_') ? call.name.slice(7).replaceAll('_', '-') : ''; args = call.args; }

    if (!allowed.includes(operation as WorkerOperation)) throw Error('Policy denied');

    const schema = operations[operation as WorkerOperation].schema;
    const parsed = (bundle && ['list', 'read', 'write'].includes(operation) ? (schema as z.ZodObject).extend(member) : schema).parse(args);

    return mechanics.call({ ...call, name: 'workspace_operation', args: { area: 'source', operation, args: parsed } }, signal);
  } };
}
