import { z } from 'zod';
import { createS3WorkflowStore } from '@candidate/workflow-store-s3';
import { createR2Runner, type PendingReview } from './runner.js';
import { productionOptions } from './cli-command.js';

export const qualificationBase = 'qualification/tanstack-workflows-vk-46e5/' as const;
const uuid = z.string().uuid();

/** Authority is supplied by a future host, not inferred by this application worker. */
export interface HostOwnedScope {
  prefix: string;
  attempt: string;
  ownership: 'host-reservation-acknowledged';
}

export function validateScope(scope: HostOwnedScope): void {
  uuid.parse(scope.attempt);

  if (scope.ownership !== 'host-reservation-acknowledged' || scope.prefix !== `${qualificationBase}${scope.attempt}/`) throw Error('Invalid scope');
}

/** Configuration preparation only: no requests, reservation, cleanup or live command. */
export function validateApplicationConfiguration(env: NodeJS.ProcessEnv): void {
  if (env.ALOHAK_APPLICATION_WRITE !== 'I_ACCEPT_ISOLATED_TEST_WRITES' ||
      env.ALOHAK_APPLICATION_PROVIDER !== 'QUALIFIED' || env.ALOHAK_APPLICATION_PREFIX !== qualificationBase) throw Error('Invalid qualification config');

  // Reuse canonical R2 HTTPS / explicit credential validation, without changing CLI prefix guards.
  productionOptions({ ...env, ALOHAK_R2_PREFIX: 'deployment/config-validation/' });
  // Validation alone grants neither reservation authority nor permission to launch.
  // A future host must create a fresh UUID, reserve it and acknowledge ownership.
}

export type ApplicationAction =
  | { operation: 'run' }
  | { operation: 'inspect' }
  | { operation: 'answer'; review: PendingReview }
  | { operation: 'recover' }
  | { operation: 'snapshot' };
export const syntheticAnswers = { checks: ['tests', 'docs', 'rollback'], summary: 'Synthetic application qualification' };

/** Offline reusable worker action; host owns scope and transport. Never deletes or discovers. */
export async function applicationAction(scope: HostOwnedScope, options: Parameters<typeof createR2Runner>[0], action: ApplicationAction) {
  validateScope(scope);

  if (options.prefix !== scope.prefix || options.conditionalWrites !== true) throw Error('Scope mismatch');

  const runner = createR2Runner(options);
  const runId = 'application-review';

  try {
    switch (action.operation) {
      case 'run': return await runner.run('local-release', { release: 'synthetic-qualification' }, runId);
      case 'inspect': return await runner.inspect(runId);
      case 'answer': return await runner.answer(action.review, syntheticAnswers);
      case 'recover': return await runner.recover(runId);

      case 'snapshot': {
        const store = createS3WorkflowStore(options);

        try {
          return { run: await store.loadRun(runId), events: await store.readEvents({ runId }), pending: await store.loadPendingDelivery(runId) ?? null };
        } finally { store.close(); }
      }
    }
  } finally { runner.close(); }
}
