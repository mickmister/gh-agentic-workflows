import { writeFile } from 'node:fs/promises';
import { actionsProfile } from '../../../packages/workflow-runtime/src/actions-profile.ts';

const profile = actionsProfile.parse(JSON.parse(process.env.WORKFLOW_PROFILE_JSON ?? 'null'));

await writeFile(process.env.WORKFLOW_PROFILE!, JSON.stringify(profile), { mode: 0o600 });
