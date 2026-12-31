// Compile-only fixtures. No host, sandbox or workflow is launched.
import { toolDefinition } from '@tanstack/ai';
import { defineHarness, type HarnessHost } from '@tanstack/ai-harness';
import { opencodeText } from '@tanstack/ai-opencode';
import { defineSandbox, fileSkill, withSandbox } from '@tanstack/ai-sandbox';
import { dockerSandbox } from '@tanstack/ai-sandbox-docker';
import { createWorkflow } from '@tanstack/workflow-core';
import { z } from 'zod';
import { workflowAgents, reviewSchema, reviewTogether } from './agents.js';

export function authoringFixture(host: HarnessHost) {
  const sandbox = defineSandbox({ id: 'typed-example', provider: dockerSandbox({ image: 'alohak/opencode:local' }),
    workspace: { source: { type: 'none' }, skills: [fileSkill({ path: 'AGENTS.md', content: 'Stay within the assigned workspace. Never delegate.' })] } });
  const middleware = workflowAgents({
    implementer: {
      input: z.strictObject({ plan: z.string() }), output: z.strictObject({ candidate: z.string() }),
      prompt: (input: { plan: string }) => input.plan,
      harness: () => defineHarness({ name: 'implementer',
        // Native editing tools/permissions are adapter configuration, not a second tool DSL.
        adapter: opencodeText('openai/gpt-6.1-sol', { permissionMode: 'acceptEdits' }),
        systemPrompts: ['Implement only the supplied plan. Return the structured candidate.'],
        middleware: [withSandbox(sandbox)],
        tools: [toolDefinition({ name: 'check_candidate', description: 'Validate candidate identity.',
          inputSchema: z.strictObject({ candidate: z.string().min(1) }),
        }).server(args => ({ valid: Boolean(args.candidate) }))],
      }),
    },
    reviewer: {
      input: z.strictObject({ candidate: z.string() }), output: reviewSchema,
      prompt: (input: { candidate: string }) => `Review exactly ${input.candidate}. Return structured findings.`,
      harness: () => defineHarness({ name: 'reviewer', adapter: opencodeText('openai/gpt-6.3-astra'),
        systemPrompts: ['Review without edits or delegation.'], middleware: [withSandbox(sandbox)] }),
    },
  }, host);

  return createWorkflow({ id: 'typed-example', version: 'v1' }).middleware([middleware]).handler(async ctx => {
    const result = await ctx.agents.implementer.run('edit', { plan: 'Implement the assigned change' });
    const candidate: string = result.candidate;

    if (false) {
      // @ts-expect-error unknown catalog role
      await ctx.agents.typo.run('bad', {});
      // @ts-expect-error missing plan
      await ctx.agents.implementer.run('bad', {});
      // @ts-expect-error wrong input type
      await ctx.agents.implementer.run('bad', { plan: 3 });
      // @ts-expect-error output is inferred, not any
      const count: number = result.candidate;
    }

    await ctx.step('checks', () => ({ candidate, checked: true }));
    await ctx.waitForEvent('review-requested', { id: 'review-gate' });
    const main = await reviewTogether(candidate, [() => ctx.agents.reviewer.run('review', { candidate })]);

    // Later interviews must not replace or upgrade the main outcome.
    return { main, interviews: [] };
  });
}
