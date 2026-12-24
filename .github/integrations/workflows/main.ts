import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { loadActionsProfile } from '../../../packages/workflow-runtime/src/actions-profile.ts';
import { profileRecords, profileStorage } from '../../../packages/workflow-runtime/src/workflow-profile.ts';

import { actionsService, serveActionsService } from '../../../packages/workflow-runtime/src/actions-service.ts';
import { runDevelopment } from '../../../packages/workflow-runtime/src/development-native.ts';
import { AdmissionAuthority, digest } from '../../../packages/workflow-tools/src/admission.ts';
import { RecoveryAuthority } from '../../../packages/workflow-tools/src/recovery.ts';

const exec = promisify(execFile);
const profile = await loadActionsProfile(process.env.WORKFLOW_PROFILE ?? 'config/workflow-actions.json');
const records = profileRecords(profile.execution, process.env, new AbortController().signal);
const authority = new AdmissionAuthority(records);
const operation = process.argv[2];

if (operation === 'serve') {
  serveActionsService(profile, actionsService(profile, authority));
} else if (operation === 'run' || operation === 'retain') {
  const execution = process.env.WORKFLOW_EXECUTION!;

  if (!/^[a-f0-9]{64}$/.test(execution ?? '')) throw Error('Execution handle required');

  const current = await records.read(execution);

  if (!current || digest(current.value.receipt.resolved.runtime) !== digest(profile.execution.runtime)
    || digest(current.value.receipt.resolved.definition) !== digest(profile.execution.definition)
    || current.value.receipt.workspace !== profile.execution.workspace || !current.value.launch
    || current.value.launch.installationId !== profile.execution.github.installationId
    || current.value.launch.policyDigest !== digest(profile) || !profile.members.includes(current.value.launch.userId)) throw Error('Retained deployment/member mismatch');

  const home = resolve(process.env.RUNNER_TEMP ?? '/tmp', `workflow-${execution}`);

  await mkdir(home, { recursive: true, mode: 0o700 });

  if (operation === 'retain') {
    // Observation only: cannot run engine, change status or publish source.
    const storage = profileStorage(profile.execution, process.env);
    const client = new S3Client({ endpoint: storage.endpoint, region: 'auto', maxAttempts: 1,
      credentials: storage.evidence.credentials });
    const files = await readdir(home, { recursive: true, withFileTypes: true });
    const observations: Record<string, string> = {};
    let bytes = 0;

    for (const entry of files) {
      if (!entry.isFile()) continue;

      const file = join(entry.parentPath, entry.name), relative = file.slice(home.length + 1);

      if (relative.includes('source/') || relative.includes('askpass') || relative.includes('/.git/') || relative.endsWith('trusted-launch.json') || relative.endsWith('models.json')) continue;

      const content = await readFile(file);

      bytes += content.length;

      if (bytes > 24000000) throw Error('Evidence bound exceeded');

      observations[relative] = content.toString('base64');
    }

    const latest = await records.read(execution);

    await client.send(new PutObjectCommand({ Bucket: storage.evidence.bucket,
      Key: `${storage.evidence.prefix}${execution}/observations/${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}.json`,
      IfNoneMatch: '*',
      Body: JSON.stringify({ execution, receipt: latest?.value.receipt, observations }), ContentType: 'application/json' }));
  } else {
    if (process.env.WORKFLOW_PROFILE_DIGEST !== digest(profile) || process.env.GITHUB_REPOSITORY !== profile.execution.runtime.repository
      || process.env.GITHUB_SHA !== profile.execution.runtime.commit || process.env.GITHUB_REF !== `refs/heads/${profile.dispatchBranch}` || process.env.GITHUB_ACTOR_ID !== current.value.launch.userId
      || !/^\d+$/.test(process.env.GITHUB_RUN_ID ?? '') || !/^\d+$/.test(process.env.GITHUB_RUN_ATTEMPT ?? '')
      || process.env.GITHUB_JOB !== 'native') throw Error('Provider actor/runtime/profile tuple mismatch');

    // Verify GitHub's own run actor/attempt/ref with runner token, independent of inputs.
    const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}/attempts/${process.env.GITHUB_RUN_ATTEMPT}`, {
      headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });

    if (!response.ok) throw Error('Provider run verification failed');

    const run = await response.json() as any;

    if (String(run.actor?.id) !== current.value.launch.userId || run.head_sha !== profile.execution.runtime.commit || run.event !== 'workflow_dispatch') throw Error('Provider run mismatch');

    const source = current.value.receipt.resolved.sources[0];

    if (!source || source.repository !== profile.source.repository || current.value.receipt.resolved.sources.length !== 1) throw Error('Source grant mismatch');

    // Source token is installation-restricted by the workflow; never forwarded to workers or checks.
    const token = process.env.WORKFLOW_SOURCE_TOKEN;

    if (!token) throw Error('Restricted source installation token required');

    const askpass = join(home, 'askpass');

    await writeFile(askpass, '#!/bin/sh\ncase "$1" in *Username*) printf "%s" x-access-token ;; *) printf "%s" "$WORKFLOW_GIT_TOKEN" ;; esac\n', { mode: 0o700 });
    const networkEnv = { GIT_ASKPASS: askpass, WORKFLOW_GIT_TOKEN: token };
    const cleanEnv = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
    const directory = join(home, 'source'), remote = `https://github.com/${source.repository}.git`;

    await exec('git', ['clone', '--no-checkout', '--no-tags', remote, directory], { env: { ...cleanEnv, ...networkEnv }, timeout: 60000 });
    await exec('git', ['-C', directory, 'checkout', '--detach', source.commit], { env: cleanEnv, timeout: 30000 });
    const deadline = Date.now() + (profile.execution.timeoutSeconds - profile.execution.retentionReserveSeconds) * 1000;
    const abort = new AbortController();

    process.once('SIGTERM', () => abort.abort(Error('Runner stopping')));
    const result = await runDevelopment({ profile, authority, recovery: new RecoveryAuthority(authority, records),
      binding: { execution, actor: current.value.actor, installationId: profile.execution.github.installationId, workspace: profile.execution.workspace,
        runtime: profile.execution.runtime, provider: { repository: process.env.GITHUB_REPOSITORY!, runId: process.env.GITHUB_RUN_ID!, attempt: Number(process.env.GITHUB_RUN_ATTEMPT), job: 'native' },
        occurrence: 'development', contextDigest: digest([current.value.digest, digest(profile)]), environmentDigest: digest({ node: process.version, platform: process.platform }), deadline },
      checkout: process.cwd(), directory, home, remote, networkEnv, signal: abort.signal });

    await writeFile(join(home, 'receipt.json'), JSON.stringify(result), { mode: 0o600 });
  }
} else throw Error('Expected serve, run or retain');
