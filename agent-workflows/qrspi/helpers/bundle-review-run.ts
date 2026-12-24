#!/usr/bin/env -S node --experimental-strip-types
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { command } from '../../../packages/workflow-runtime/src/process.ts';
import { configurePi } from '../../../packages/workflow-runtime/src/pi.ts';
import { executionBudgetSeconds } from './execution-policy.ts';
import { loadBundle, validateReviewers, writePrivate } from './bundle-review.ts';

export async function runBundleReview(bundleFile: string, output: string) {
  output = resolve(output); const bundle = await loadBundle(resolve(bundleFile));
  const definition = fileURLToPath(new URL('../../bundle-review.yml', import.meta.url));
  const yaml = await readFile(definition, 'utf8');
  const reviewers = validateReviewers(JSON.parse(parse(yaml).inputs.reviewers.default));

  await mkdir(output, { mode: 0o700 });
  await writeFile(join(output, 'bundle.json'), JSON.stringify(bundle), { mode: 0o600 });
  await writePrivate(output, 'reviewers.json', reviewers);
  await configurePi(output); await mkdir(join(output, '.specify'), { mode: 0o700 });
  const executable = join(output, 'pi-entry.ts');

  await writeFile(executable, `#!/usr/bin/env -S node --experimental-strip-types\nimport ${JSON.stringify(pathToFileURL(fileURLToPath(new URL('./bundle-review-pi.ts', import.meta.url))).href)};\n`, { flag: 'wx', mode: 0o700 });
  const env: NodeJS.ProcessEnv = {};

  for (const key of ['PATH', 'INFERENCE_BASE_URL', 'INFERENCE_API_KEY', 'CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET', 'WORKFLOW_MODEL', 'WORKFLOW_MODEL_METADATA']) if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, { HOME: output, BUNDLE_REVIEW_HOME: output, SPECKIT_INTEGRATION_PI_EXECUTABLE: executable });
  const controller = new AbortController(), stop = () => controller.abort(new Error('Bundle review interrupted'));

  process.once('SIGTERM', stop); process.once('SIGINT', stop);

  try {
    const result = await command([process.env.WORKFLOW_SPECIFY!, 'workflow', 'run', definition, '--json'], { directory: join(output, 'engine'), cwd: output, env, signal: controller.signal, seconds: executionBudgetSeconds });

    assert.equal(JSON.parse(result.stdout).status, 'completed', 'Spec Kit did not complete');
    const responses = [];

    for (const reviewer of reviewers) {
      const completed = JSON.parse(await readFile(join(output, reviewer.id, 'completed.json'), 'utf8'));
      const submission = JSON.parse(await readFile(join(output, reviewer.id, 'submission.json'), 'utf8'));

      responses.push({ completed, submission });
    }

    assert.equal(new Set(responses.map(r => r.completed.sessionId)).size, reviewers.length, 'Distinct sessions required');
    const resultValue = { status: 'completed', request: bundle.request.pin, responses, remotePersisted: false, phaseApproval: false };

    await writePrivate(output, 'result.json', resultValue);

    return resultValue;
  } finally { process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [bundle, output] = process.argv.slice(2);

  assert(bundle && output && process.env.WORKFLOW_SPECIFY, 'Usage: WORKFLOW_SPECIFY=... bundle-review-run.ts BUNDLE_JSON NEW_PRIVATE_OUTPUT');
  console.log(JSON.stringify(await runBundleReview(bundle, output), null, 2));
}
