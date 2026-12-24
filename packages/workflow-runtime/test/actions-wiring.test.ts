import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

test('Actions entry uses existing inference secret and one pinned packageManager bootstrap per checkout', () => {
  const pin = 'pnpm/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1';

  assert.equal(JSON.parse(readFileSync('package.json', 'utf8')).packageManager, 'pnpm@12.18.0');

  for (const name of ['workflow-dogfood', 'workflow-runtime-ci']) {
    const workflow = parse(readFileSync(`.github/workflows/${name}.yml`, 'utf8'));
    const steps = (workflow.jobs.native ?? workflow.jobs.runtime).steps;
    const setups = steps.filter((s: any) => s.uses?.startsWith('pnpm/action-setup@'));

    assert.equal(setups.length, name === 'workflow-dogfood' ? 1 : 2);
    assert.equal(setups[0].with.version, undefined, 'root reads exact packageManager rather than duplicate version');

    for (const step of setups) { assert.equal(step.uses, pin); assert.equal(step.with.run_install, false); }

    for (let i = 0; i < steps.length; i++) {
      assert.notEqual(!!steps[i].run, !!steps[i].uses);

      if (steps[i].uses) assert.match(steps[i].uses, /@[a-f0-9]{40}$/);

      if (steps[i].run === 'pnpm install --frozen-lockfile --ignore-scripts') assert.equal(steps[i - 1].uses, pin);
    }

    if (name === 'workflow-dogfood') {
      const run = steps.find((s: any) => s.name === 'Run retained native execution');

      assert.equal(run.env.INFERENCE_BASE_URL, '${{ secrets.INFERENCE_BASE_URL }}');
      assert.equal(run.env.INFERENCE_API_KEY, '${{ secrets.INFERENCE_API_KEY }}');
      assert.equal(workflow.concurrency['cancel-in-progress'], false);
    } else {
      const uv = steps.findIndex((s: any) => s.uses === 'astral-sh/setup-uv@37802adc94f370d6bfd71619e3f0bf239e1f3b78');
      const engine = steps.findIndex((s: any) => s.run === 'uv sync --project toolchains/spec-kit --frozen --python 3.12.16 --no-dev');
      const tools = steps.findIndex((s: any) => s['working-directory'] === 'packages/workflow-tools' && s.run === 'pnpm run check && pnpm test && pnpm run bundle');

      assert.ok(uv >= 0 && engine > uv && tools > engine, 'required real-engine tools tests must follow frozen pinned Spec Kit installation');
      assert.equal(steps[uv].with.version, '0.13.7');
      assert.equal(steps[uv].with['enable-cache'], false);
      const external = steps.findIndex((s: any) => s.with?.path === '.qrspi-review-cli');

      assert.ok(external > 0);
      assert.equal(steps[external + 1].uses, pin);
      assert.equal(steps[external + 1].with.version, '12.18.0');
      assert.equal(steps[external + 2]['working-directory'], '.qrspi-review-cli');
    }
  }
});
