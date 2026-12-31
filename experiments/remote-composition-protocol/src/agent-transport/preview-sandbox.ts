import { defineSandbox, type SandboxDefinition, type SandboxProvider } from '@tanstack/ai-sandbox';

type Config = Parameters<typeof defineSandbox>[0];
const admitted = new WeakSet<SandboxDefinition>();

/** Construct the real public definition with stable capabilities BEFORE its
 * acquisition closure exists. No resources are acquired at construction. */
export function definePreviewSandbox(input: Config): SandboxDefinition {
  const owner = input.provider;
  const provider: SandboxProvider = Object.freeze({
    name: owner.name,
    capabilities: owner.capabilities.bind(owner),
    create: owner.create.bind(owner), resume: owner.resume.bind(owner), destroy: owner.destroy.bind(owner),
    ...(owner.restoreSnapshot ? { restoreSnapshot: owner.restoreSnapshot.bind(owner) } : {}),
    ...(owner.deleteSnapshot ? { deleteSnapshot: owner.deleteSnapshot.bind(owner) } : {}),
  });
  const config = Object.freeze({ ...input, provider,
    lifecycle: input.lifecycle && Object.freeze({ ...input.lifecycle }),
    workspace: input.workspace && Object.freeze({ ...input.workspace }),
    hooks: input.hooks && Object.freeze({ ...input.hooks }),
  });
  const definition = Object.freeze(defineSandbox(config));

  admitted.add(definition);

  return definition;
}

export function isPreviewSandbox(definition: SandboxDefinition): boolean {
  return admitted.has(definition);
}
