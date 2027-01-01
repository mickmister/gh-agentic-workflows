// Remote composition: execution admission and authoring share authentication,
// never durable state or grants.
import { z } from 'zod';
import { validRemoteScope, sameRemoteScope, remoteScopeIdentity, remoteExecutionId, type RemoteScope } from './remote-layout.ts';
import { descriptor, intent, jsonObject, type Intent } from './contracts.ts';
import { CapabilityError, type Invocation } from './definitions.ts';
import { remoteDigest, remoteSpecification, stableJson, threadContext, validateRemoteRecord,
  type RemoteRecord, type RemoteSpecification, type RemoteThread, type RemoteVersioned } from './remote-contract.ts';

export interface RemoteRecords {
  read(id: string): Promise<RemoteVersioned | null>;
  /** Atomic conditional write, never check-before-PUT. No SDK retries. */
  replace(id: string, expected: string | null, value: RemoteRecord): Promise<RemoteVersioned | null>;
  page(scope: { workspace: string; actor: string }, cursor?: string): Promise<{ rows: RemoteVersioned[]; cursor?: string }>;
}
export type RemotePrincipal = RemoteScope & { actor: string; workspace: string };
export interface RemoteHost {
  principal(context: Invocation): Promise<RemotePrincipal>;
  authorize(specification: RemoteSpecification, principal: RemotePrincipal): Promise<void>;
  catalog(principal: RemotePrincipal): Promise<z.infer<typeof descriptor>[]>;
  resolve(input: Intent, principal: RemotePrincipal): Promise<Omit<RemoteSpecification, 'thread'>>;
  thread(context: Invocation): Promise<RemoteThread | undefined>;
  dispatch(record: RemoteRecord, principal: RemotePrincipal): Promise<void>;
  evidence(record: RemoteRecord, principal: RemotePrincipal): Promise<z.infer<typeof jsonObject>>;
  readWorkflow?(workflow: string, principal: RemotePrincipal): Promise<unknown>;
  writeWorkflow?(input: Record<string, unknown>, principal: RemotePrincipal): Promise<unknown>;
  validateWorkflowDraft?(input: Record<string, unknown>, principal: RemotePrincipal): Promise<unknown>;
  publishWorkflow?(input: Record<string, unknown>, principal: RemotePrincipal): Promise<unknown>;
}

export function remoteServices(records: RemoteRecords, host: RemoteHost) {
  async function principal(context: Invocation, workspace?: string) {
    const p = await host.principal(context);

    if (!/^github:\d+$/.test(p.actor) || p.actor !== context.actor || !validRemoteScope(p) || workspace !== undefined && p.workspace !== workspace)
      throw new CapabilityError('Verified remote account and workspace required');

    return p;
  }

  async function owned(row: RemoteVersioned | null, p: RemotePrincipal) {
    if (!row) throw new CapabilityError('Remote execution unavailable');

    const value = await validateRemoteRecord(row.value);

    if (value.actor !== p.actor || !sameRemoteScope(value, p) || value.specification.intent.workspace !== p.workspace)
      throw new CapabilityError('Remote execution outside current scope');

    await host.authorize(value.specification, p);

    return { ...row, value };
  }

  async function resolve(input: Intent, p: RemotePrincipal, thread?: RemoteThread) {
    const spec = remoteSpecification.parse({ ...await host.resolve(input, p), ...(thread ? { thread } : {}) });

    if (stableJson(input) !== stableJson(spec.intent)) throw new CapabilityError('Resolver changed authored intent');

    const catalog = (await host.catalog(p)).map(item => descriptor.parse(item));

    if (!catalog.some(item => item.id === input.workflow && stableJson(item.definition) === stableJson(spec.definition)))
      throw new CapabilityError('Definition outside managed deployment catalog');

    await host.authorize(spec, p);

    return spec;
  }

  async function thread(context: Invocation) { const value = await host.thread(context);

    return value === undefined ? undefined : threadContext.parse(value); }

  async function dispatch(row: RemoteVersioned, p: RemotePrincipal, context: Invocation) {
    if (row.value.phase !== 'known-unsent') return row.value.receipt;

    context.signal.throwIfAborted();
    await host.authorize(row.value.specification, p);
    const attempted = await validateRemoteRecord({ ...row.value, phase: 'attempted' });
    let claimed: RemoteVersioned | null;

    try { claimed = await records.replace(attempted.id, row.version, attempted); }
    catch { return (await owned(await records.read(attempted.id), p)).value.receipt; }

    if (!claimed) return (await owned(await records.read(attempted.id), p)).value.receipt;

    await owned(claimed, p);
    await host.dispatch(attempted, p);

    return (await owned(await records.read(attempted.id), p)).value.receipt;
  }

  const services = {
    workflow_read: async (raw: Record<string, unknown>, context: Invocation) => {
      const p = await principal(context, String(raw.workspace));

      if (!host.readWorkflow) throw new CapabilityError('Remote authoring unavailable');

      return host.readWorkflow(String(raw.workflow), p);
    },
    workflow_write: async (raw: Record<string, unknown>, context: Invocation) => {
      const p = await principal(context, String(raw.workspace));

      if (!host.writeWorkflow) throw new CapabilityError('Remote authoring unavailable');

      await context.authorize('workflow_write', raw);

      return host.writeWorkflow(raw, p);
    },
    workflow_publish: async (raw: Record<string, unknown>, context: Invocation) => {
      const p = await principal(context, String(raw.workspace));

      if (!host.publishWorkflow) throw new CapabilityError('Remote authoring unavailable');

      await context.authorize('workflow_publish', raw);

      return host.publishWorkflow(raw, p);
    },
    workflow_list: async (raw: Record<string, unknown>, context: Invocation) => {
      const p = await principal(context, String(raw.workspace));

      return { workflows: (await host.catalog(p)).map(item => descriptor.parse(item)) };
    },
    workflow_describe: async (raw: Record<string, unknown>, context: Invocation) => {
      const p = await principal(context, String(raw.workspace));
      const found = (await host.catalog(p)).map(item => descriptor.parse(item)).find(item => item.id === raw.workflow);

      if (!found) throw new CapabilityError('Managed workflow unavailable');

      return found;
    },
    workflow_validate: async (raw: Record<string, unknown>, context: Invocation) => {
      if (raw.mode === 'draft') {
        const p = await principal(context, String(raw.workspace));

        if (!host.validateWorkflowDraft) throw new CapabilityError('Remote draft validation unavailable');

        return host.validateWorkflowDraft(raw, p);
      }

      const input = intent.parse(raw), p = await principal(context, input.workspace);

      return { valid: true, resolved: (await resolve(input, p, await thread(context))).resolved };
    },
    workflow_run: async (raw: Record<string, unknown>, context: Invocation) => {
      const input = intent.parse(raw), p = await principal(context, input.workspace), origin = await thread(context);
      const id = await remoteExecutionId(p, input.key);
      let row = await records.read(id);

      if (!row) {
        context.signal.throwIfAborted();
        await context.authorize('workflow_run', input);
        const specification = await resolve(input, p, origin);
        const value = await validateRemoteRecord({ version: 1, id, actor: p.actor, ...remoteScopeIdentity(p),
          phase: 'known-unsent', specification, specDigest: await remoteDigest(specification),
          receipt: { id, workspace: input.workspace, state: 'dispatching', resolved: specification.resolved } });

        try { row = await records.replace(id, null, value); } catch { row = await records.read(id); }

        row ??= await records.read(id);
      }

      row = await owned(row, p);

      if (stableJson(row.value.specification.intent) !== stableJson(input) || stableJson(row.value.specification.thread ?? null) !== stableJson(origin ?? null)) throw new CapabilityError('Remote intent key conflict');

      await context.authorize('workflow_run', input);

      return dispatch(row, p, context);
    },
    workflow_status: async (raw: Record<string, unknown>, context: Invocation) =>
      (await owned(await records.read(String(raw.id)), await principal(context))).value.receipt,
    workflow_evidence: async (raw: Record<string, unknown>, context: Invocation) => {
      const p = await principal(context), row = await owned(await records.read(String(raw.id)), p);

      return { id: row.value.id, evidence: await host.evidence(row.value, p), rawAccess: 'authorized-host-only' };
    },
  };

  return { services,
    async threadPage(context: Invocation, logicalId: string, cursor?: string) {
      const p = await principal(context), id = threadContext.shape.id.parse(logicalId);
      const page = await records.page({ workspace: p.workspace, actor: p.actor }, cursor);
      const rows: RemoteRecord[] = [];

      for (const row of page.rows) { const checked = await owned(row, p);

        if (checked.value.specification.thread?.id === id) rows.push(checked.value); }

      return { rows, ...(page.cursor ? { cursor: page.cursor } : {}) };
    },
  };
}
