import { connectStdio } from '../src/stdio.ts';
import { CapabilityError } from '../src/definitions.ts';

// Test-only host. Never installed as the operational server.
await connectStdio(async (callId, signal) => ({
  actor: 'stdio-fixture', callId, signal,
  async authorize(_tool, input) {
    if (input.workspace !== 'fixture') throw new CapabilityError('Workspace denied');
  },
  services: { async workflow_list() { return { workflows: [] }; } },
}), ['workflow_list']);
