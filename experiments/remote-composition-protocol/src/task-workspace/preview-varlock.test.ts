import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { dirname } from 'node:path';
import { probePreviewVarlock } from './preview-varlock.js';

test('installed public CLI delivers a placeholder to a genuine offline child without the synthetic secret', async t => {
  // Explicit opt-in avoids searching PATH, machine HOME, schemas or native sessions.
  const cli = process.env.PREVIEW_VARLOCK_CLI;

  if (!cli) {
    t.skip('Set PREVIEW_VARLOCK_CLI to the installed Varlock 1.26 bin/cli.js; no install or discovery is attempted');

    return;
  }

  process.env.PREVIEW_VARLOCK_TEST_AMBIENT = 'synthetic-must-not-reach-child';
  t.after(() => { delete process.env.PREVIEW_VARLOCK_TEST_AMBIENT; });
  const result = await probePreviewVarlock(cli);

  assert.equal(result.placeholder, 'observed', 'Real installed CLI did not establish placeholder compatibility; inspect private probe evidence');
  assert.equal(result.childExecuted, true);
  assert.deepEqual(result.childProof, { executed: true, hasValue: true, rawValueReceived: false, publicLabelMatches: true, ambientAbsent: true });
  assert.equal(result.substitution, 'not-attempted');
  assert.equal(result.observations.length, 2);

  for (const observation of result.observations) {
    assert.equal(observation.exit, 0);
    assert.equal(observation.signal, null);
    const schema = observation.command[observation.command.indexOf('--path') + 1];

    await assert.rejects(access(dirname(schema)), { code: 'ENOENT' });
  }

  const rules = result.observations[0];

  assert.match(rules.stdout, /Rules \(0\)/);
  assert.match(rules.stdout, /no rule/);
  assert.match(result.observations[1].stderr, /req=0 matched=0 blocked=0/);
});

test('installed strict public proxy substitutes only synthetic authorization over verified TLS to owned loopback receiver', async t => {
  const cli = process.env.PREVIEW_VARLOCK_CLI;

  if (!cli) {
    t.skip('Set PREVIEW_VARLOCK_CLI to installed Varlock 1.26; no discovery or install is attempted');

    return;
  }

  const result = await probePreviewVarlock(cli, 'substitution');

  assert.equal(result.substitution, 'observed', result.blocker ?? 'Inspect private probe evidence');
  assert.equal(result.placeholder, 'observed');
  assert.equal(result.childProof?.rawValueReceived, false);
  assert.deepEqual(result.receiverProof, { received: true, authorizationMatches: true, requestMatches: true });
  assert.match(result.observations[0].stdout, /egress mode: strict/);
  assert.match(result.observations[0].stdout, /127\.0\.0\.1 \/preview \[POST\]/);
  assert.match(result.observations[1].stderr, /req=1 matched=1 blocked=0/);

  for (const observation of result.observations) {
    assert.equal(observation.exit, 0);
    assert.equal(observation.signal, null);
    assert.equal(observation.stdout.includes('synthetic-fixture-value-not-auth'), false);
    assert.equal(observation.stderr.includes('synthetic-fixture-value-not-auth'), false);
    const schema = observation.command[observation.command.indexOf('--path') + 1];

    await assert.rejects(access(dirname(schema)), { code: 'ENOENT' });
  }
});

test('controlled client uses real TLS and public proxy to obtain a fixed Messages reply with no tools', async t => {
  const cli = process.env.PREVIEW_VARLOCK_CLI;

  if (!cli) {
    t.skip('Explicit installed Varlock CLI required');

    return;
  }

  const result = await probePreviewVarlock(cli, 'messages-controlled');

  assert.equal(result.substitution, 'observed', result.blocker);
  assert.equal(result.childProof?.rawValueReceived, false);
  assert.deepEqual(result.messagesProof, { received: true, authenticationMatches: true, requestAccepted: true, replySent: true,
    requests: [{ authenticationMatches: true, methodMatches: true, pathMatches: true, queryPresent: false, parsed: true,
      prompt: 'exact', tools: 'empty', streaming: 'absent', accepted: true, responseSent: true, replySent: true }] });
  assert.equal(result.nativeReplyObserved, false);
  assert.match(result.observations[0].stdout, /127\.0\.0\.1 \/v1\/messages \[POST\]/);
  assert.match(result.observations[1].stderr, /req=1 matched=1 blocked=0/);
});

test('standard verified HTTPS client routes loopback through public proxy with separate trust; wrong CA fails', async t => {
  const cli = process.env.PREVIEW_VARLOCK_CLI;

  if (!cli) {
    t.skip('Explicit installed Varlock CLI required');

    return;
  }

  const good = await probePreviewVarlock(cli, 'messages-standard');

  assert.equal(good.substitution, 'observed');
  assert.equal(good.placeholder, 'observed');
  assert.equal(good.childExecuted, true);
  assert.deepEqual(good.bindingProof, { inheritedProxyLoopback: true, inheritedNodeTrustsProxy: true,
    inheritedNodeTrustsReceiver: false, inheritedBypassesLoopback: true, proxyCaAvailable: true, separateTrust: true,
    childTrustsProxyOnly: true, childBypassEmpty: true, placeholderPresent: true, placeholderIsRaw: false });
  assert.equal(good.messagesProof?.replySent, true);
  assert.equal(good.proxyProof?.singleMatchedRequest, true);

  const bad = await probePreviewVarlock(cli, 'messages-wrong-ca');

  assert.equal(bad.substitution, 'blocked');
  assert.equal(bad.bindingProof?.childTrustsProxyOnly, false);
  assert.equal(bad.messagesProof?.received, false, 'receiver CA alone must not trust proxy TLS');
  assert.notEqual(bad.observations[1].exit, 0);
});

test('native mode fails closed outside parent network-none execution without launching client', async () => {
  const { requireNativeContainer } = await import('./preview-varlock-messages.js');

  // Normal focused test environment is deliberately not a native qualification run.
  if (process.env.PREVIEW_VARLOCK_NATIVE === 'parent-network-none') return;

  await assert.rejects(requireNativeContainer(), /Parent network-none container required/);
});

test('probe refuses implicit CLI lookup before touching a fixture or host schema', async () => {
  await assert.rejects(probePreviewVarlock('varlock'), /Absolute installed CLI path required/);
});
