// Separate remote stdio composition; never starts the local HTTP executor.
import { createMcpServer } from 'devframe/adapters/mcp';
import { disableServicePackages, workflowMcpProjection } from './mcp.ts';
import type { ContextFactory } from './definitions.ts';
import { remoteTools } from './remote-contract.ts';

export async function connectRemoteStdio(contextFor: ContextFactory) {
  const projected = workflowMcpProjection(contextFor, remoteTools);
  const handle = await createMcpServer({ id: 'remote-workflows', version: '0.0.0', name: 'Remote workflows',
    packageName: '@mickmister/workflow-tools', homepage: 'https://github.com/mickmister/gh-agentic-workflows', description: 'Canonical remote workflow tools',
    async setup(ctx) {
      disableServicePackages(ctx.services);
      Object.defineProperty(ctx.views, 'hostStatic', { value() { throw Error('Remote static assets disabled'); } });
      projected.setup(ctx);
    } }, { transport: 'stdio', exposeSharedState: false,
    invokeTool: call => projected.invokeTool(call) });

  return { async stop() {
    projected.shutdown.abort(Error('Remote stdio closing'));
    await handle.stop();
    await Promise.allSettled(projected.pending);
  } };
}
