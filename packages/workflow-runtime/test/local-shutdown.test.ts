import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { localShutdownExitCode } from '../src/local-shutdown.ts';

test('restart uncertainty fails closed despite empty process sets, including CLI process classification', async () => {
  const report = { restartReconciliation: 'not-performed', unresolved: [], undrained: [], transport: { drained: true, disposed: true } };

  assert.equal(localShutdownExitCode(report, { socketsClosed: true }), 1);
  assert.equal(localShutdownExitCode({ ...report, restartReconciliation: 'complete' }, { socketsClosed: true }), 0);
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `import {localShutdownExitCode} from ${JSON.stringify(new URL('../src/local-shutdown.ts', import.meta.url).href)}; process.exitCode=localShutdownExitCode(${JSON.stringify(report)}, {socketsClosed:true});`], { stdio: 'pipe' });

    child.once('error', reject); child.once('exit', resolve);
  });

  assert.equal(code, 1);
});
