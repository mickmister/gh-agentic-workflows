import { appendFile } from 'node:fs/promises';
import { loadActionsProfile } from '../../../packages/workflow-runtime/src/actions-profile.ts';
import { digest } from '../../../packages/workflow-tools/src/admission.ts';

const profile = await loadActionsProfile(process.env.WORKFLOW_PROFILE!);

if (digest(profile) !== process.env.WORKFLOW_PROFILE_DIGEST || profile.execution.runtime.commit !== process.env.GITHUB_SHA) throw Error('Pinned profile mismatch');

const [owner, repository] = profile.source.repository.split('/');

await appendFile(process.env.GITHUB_OUTPUT!, `owner=${owner}\nrepository=${repository}\n`);
