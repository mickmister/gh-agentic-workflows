import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectNativeResult } from './preview-varlock-native-result.js';
import { probePreviewVarlock, type VarlockCompatibility } from './preview-varlock.js';
import { classifyNativeDiagnostics } from './preview-varlock-diagnostics.js';

const taint = '/synthetic/private/path Authorization: Bearer synthetic-marker arbitrary-body';
const rule = { command: [taint], exit: 0, signal: null, stdout: taint, stderr: taint };
const execution = { command: [taint], exit: 1, signal: null, stdout: taint, stderr: taint };

for (const [name, observations] of Object.entries({ missingRule: [rule], failedRules: [{ ...rule, exit: 1 }],
  failedExecution: [rule, execution], success: [rule, { ...execution, exit: 0 }] })) {
  test(`complete serialized native ${name} result contains only allowlisted evidence`, () => {
    const input: VarlockCompatibility = { version: '1.26.0', placeholder: 'blocked', substitution: name === 'success' ? 'observed' : 'blocked',
      blocker: taint, childExecuted: name === 'success', observations,
      nativeDiagnostics: classifyNativeDiagnostics(taint, 'ECONNREFUSED\nProxy session synthetic summary: req=0 matched=0 blocked=0'),
      messagesProof: { received: false, authenticationMatches: false, requestAccepted: false, replySent: false } };

    // Simulate extra future/untrusted fields at several levels: never use spreads.
    Object.assign(input, { raw: taint, bindingProof: {
      inheritedProxyLoopback: true, inheritedNodeTrustsProxy: true, inheritedNodeTrustsReceiver: false,
      inheritedBypassesLoopback: true, proxyCaAvailable: true, separateTrust: true, childTrustsProxyOnly: true,
      childBypassEmpty: true, placeholderPresent: true, placeholderIsRaw: false, raw: taint,
    } });
    Object.assign(input.messagesProof!, { raw: taint });
    Object.assign(input.nativeDiagnostics!, { raw: taint });
    input.nativeDiagnostics!.categories.push(taint as never);
    const result = projectNativeResult(input);
    const serialized = JSON.stringify(result);

    for (const forbidden of [taint, 'synthetic-marker', '/synthetic', 'Authorization', 'arbitrary-body', 'command', 'stdout', 'stderr', 'raw']) {
      assert.equal(serialized.includes(forbidden), false, forbidden);
    }

    assert.deepEqual(result.observations, []);
    assert.equal(result.placeholder, 'unobserved');
    assert.equal(result.nativeStages?.length, observations.length);
    assert.equal(result.bindingProof?.childTrustsProxyOnly, true);
    assert.deepEqual(result.nativeDiagnostics?.categories, ['connectivity']);
    assert.equal(result.nativeDiagnostics?.summary.requests, 0);
    assert.equal(input.observations[0].stdout, taint, 'projection must not erase controlled observation data');
  });
}

test('native prerequisite exceptions do not expose supplied paths', async () => {
  await assert.rejects(probePreviewVarlock('/synthetic/nonexistent/cli.js', 'messages-native'),
    error => error instanceof Error && error.message === 'Native fixture prerequisite or execution failed; no raw diagnostics returned');
});
